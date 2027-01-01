/* Reads a Tally "Tax Invoice" PDF (printed to PDF, so it has real text) in the browser and returns
   its header, consignee, transport details and item lines. Nothing is uploaded anywhere.
   pdf.js is loaded from lib/ the first time it is needed. */
(function(){
let loading=null;
function loadPdfJs(){
  if(window.pdfjsLib)return Promise.resolve(window.pdfjsLib);
  if(loading)return loading;
  loading=new Promise((res,rej)=>{const s=document.createElement('script');s.src='lib/pdf.min.js';
    s.onload=()=>{try{window.pdfjsLib.GlobalWorkerOptions.workerSrc='lib/pdf.worker.min.js';res(window.pdfjsLib)}catch(e){rej(e)}};
    s.onerror=()=>rej(new Error('The PDF reader could not be loaded.'));document.head.appendChild(s)});
  return loading;
}
// text items → lines of segments (words that sit close together are one segment)
async function pdfLines(buf){
  const lib=await loadPdfJs();
  const doc=await lib.getDocument({data:new Uint8Array(buf),isEvalSupported:false}).promise;
  const pages=[];
  for(let p=1;p<=Math.min(doc.numPages,6);p++){
    const page=await doc.getPage(p),tc=await page.getTextContent();
    const items=tc.items.filter(i=>i.str&&i.str.trim()).map(i=>({s:i.str,x:i.transform[4],y:i.transform[5],w:i.width,h:Math.abs(i.transform[3])||8}));
    items.sort((a,b)=>b.y-a.y||a.x-b.x);
    const rows=[];
    for(const it of items){const r=rows.find(r=>Math.abs(r.y-it.y)<=Math.max(2,it.h*.35));if(r)r.items.push(it);else rows.push({y:it.y,items:[it]})}
    rows.sort((a,b)=>b.y-a.y);
    for(const r of rows){
      r.items.sort((a,b)=>a.x-b.x);const segs=[];
      for(const it of r.items){const last=segs[segs.length-1];const gap=last?it.x-last.x2:99;
        if(last&&gap<Math.max(3,it.h*.6)){last.s+=(gap>it.h*.15&&!/\s$/.test(last.s)&&!/^\s/.test(it.s)?' ':'')+it.s;last.x2=it.x+it.w}
        else segs.push({s:it.s,x:it.x,x2:it.x+it.w})}
      segs.forEach(g=>g.s=g.s.replace(/\s+/g,' ').trim());
      pages.push({y:r.y,segs:segs.filter(g=>g.s),text:segs.map(g=>g.s).join('  ').trim()});
    }
  }
  return pages;
}
const num=s=>{const n=parseFloat(String(s).replace(/,/g,''));return isFinite(n)?n:null};
const VEH=/\b([A-Z]{2})[\s-]?(\d{1,2})[\s-]?([A-Z]{0,3})[\s-]?(\d{3,4})\b/;
function parse(L){
  const out={seller:'',invoiceNo:'',date:'',consignee:{name:'',address:'',gstin:'',state:'',contact:'',person:''},transporter:'',destination:'',vehicle:'',lr:'',terms:'',items:[],warnings:[]};
  const idx=re=>L.findIndex(l=>re.test(l.text));
  if(idx(/tax\s*invoice|invoice/i)<0)throw new Error('This does not look like an invoice.');
  // right-hand block starts where "Invoice No." is printed
  const invLine=L.find(l=>l.segs.some(g=>/^invoice no\.?/i.test(g.s)));
  const splitX=invLine?invLine.segs.find(g=>/^invoice no\.?/i.test(g.s)).x-4:1e9;
  const left=l=>l.segs.filter(g=>g.x<splitX).map(g=>g.s).join(' ').trim();
  const right=l=>l.segs.filter(g=>g.x>=splitX);
  const RL0=/^(delivery note|mode\/terms|reference no|other references|buyer'?s order|dispatch doc|dispatched through|bill of lading|terms of delivery)/i;
  if(invLine){const i=L.indexOf(invLine);
    // seller: the first left-hand text at or after the "Invoice No." line
    for(let j=Math.max(0,i-1);j<Math.min(L.length,i+4);j++){const s=left(L[j]).replace(/^tax invoice\s*/i,'').trim();if(s&&!/^tax invoice$/i.test(s)){out.seller=s;break}}
    // invoice no. and date: the first right-hand values below the labels
    let v=[];for(let j=i+1;j<Math.min(L.length,i+4);j++){const r=right(L[j]).map(g=>g.s);if(r.length&&!r.some(s=>RL0.test(s))){v=r;break}}
    const d=v.find(s=>/^\d{1,2}[-\/. ][A-Za-z]{3}[-\/. ]\d{2,4}$|^\d{1,2}[-\/.]\d{1,2}[-\/.]\d{2,4}$/.test(s));
    out.invoiceNo=(v.find(s=>s!==d)||'').trim();out.date=d||''}
  // label in the right block, value in the same column on one of the next lines
  const RL=/^(invoice no|delivery note|mode\/terms|reference no|other references|buyer'?s order|dated|dispatch doc|dispatched through|destination|bill of lading|motor vehicle|terms of delivery)/i;
  function valueUnder(labelRe,endLabelRe){
    for(let i=0;i<L.length;i++){const g=right(L[i]).find(s=>labelRe.test(s.s));if(!g)continue;
      const endG=endLabelRe?right(L[i]).find(s=>endLabelRe.test(s.s)&&s.x>g.x):null;const x0=g.x-6,x1=endG?endG.x-4:1e9;
      for(let j=i+1;j<Math.min(L.length,i+4);j++){const r=right(L[j]);if(r.some(s=>RL.test(s.s)))return '';
        const v=r.filter(s=>s.x>=x0&&s.x<x1).map(s=>s.s).join(' ').trim();if(v)return v}
      return ''}
    return ''}
  out.transporter=valueUnder(/^dispatched through/i,/^destination/i);
  out.destination=valueUnder(/^destination/i);
  const lrv=valueUnder(/^bill of lading/i,/^motor vehicle/i),mv=valueUnder(/^motor vehicle/i);
  out.lr=lrv.replace(/\s*dt\.?\s*\S+$/i,'').trim();
  const vm=(mv+' '+lrv).toUpperCase().match(VEH);out.vehicle=vm?[vm[1],vm[2],vm[3],vm[4]].filter(Boolean).join(' ').replace(/^(\w{2}) (\d+) /,'$1-$2 '):'';
  out.terms=valueUnder(/^terms of delivery/i);
  // consignee (ship to), else buyer (bill to)
  let ci=idx(/consignee\s*\(ship to\)/i);if(ci<0)ci=idx(/buyer\s*\(bill to\)/i);
  if(ci>=0){const c=out.consignee;const addr=[];
    for(let j=ci+1;j<L.length;j++){const t=left(L[j]);if(!t)continue;if(/^buyer\s*\(bill to\)|^sl\b|description of goods/i.test(t))break;
      const kv=t.match(/^(gstin\/uin|state name|contact person|contact|pan\/it no|place of supply|e-?mail)\s*:\s*(.*)$/i);
      if(kv){const k=kv[1].toLowerCase(),v=kv[2].trim();if(k.startsWith('gstin'))c.gstin=v;else if(k==='state name')c.state=v.replace(/,\s*code.*$/i,'');else if(k==='contact person')c.person=v;else if(k==='contact')c.contact=v;continue}
      if(!c.name)c.name=t;else addr.push(t)}
    c.address=addr.join(', ').replace(/\s*,\s*,/g,',').replace(/,\s*$/,'')}
  // items table
  const hi=L.findIndex(l=>/description of goods/i.test(l.text)&&/quantity/i.test(l.text));
  if(hi<0)throw new Error('The item table was not found in this invoice.');
  const qtyG=L[hi].segs.find(g=>/^quantity/i.test(g.s));
  const ROW=/^(\d{1,3})\s+(.+?)\s+(\d{4,8})\s+(-?[\d,]*\.?\d+)\s*([A-Za-z][A-Za-z.]*)\s+([\d,]*\.?\d+)\s+([A-Za-z][A-Za-z.]*)\s+(-?[\d,]+\.\d{2})$/;
  const ROW2=/^(\d{1,3})\s+(.+?)\s+(-?[\d,]*\.?\d+)\s*([A-Za-z][A-Za-z.]*)\s+([\d,]*\.?\d+)\s+([A-Za-z][A-Za-z.]*)\s+(-?[\d,]+\.\d{2})$/;
  for(let j=hi+1;j<L.length;j++){const l=L[j],t=l.segs.map(g=>g.s).join(' ').replace(/\s+/g,' ').trim();
    if(/^no\.?$/i.test(t))continue;
    if(/amount chargeable|^total\b|\btotal\s+[\d,]|₹/i.test(t))break;
    let m=t.match(ROW),it=null;
    if(m)it={sl:+m[1],desc:m[2].trim(),hsn:m[3],qty:num(m[4]),unit:m[5].replace(/\.$/,''),rate:num(m[6]),per:m[7].replace(/\.$/,''),amount:num(m[8])};
    else if((m=t.match(ROW2)))it={sl:+m[1],desc:m[2].trim(),hsn:'',qty:num(m[3]),unit:m[4].replace(/\.$/,''),rate:num(m[5]),per:m[6].replace(/\.$/,''),amount:num(m[7])};
    if(it){out.items.push(it);continue}
    const a=t.match(/^\(\s*([\d,]*\.?\d+)\s*([A-Za-z][A-Za-z.]*)\s*\)$/);
    if(a&&out.items.length){const last=out.items[out.items.length-1];if(!last.alt)last.alt={qty:num(a[1]),unit:a[2].replace(/\.$/,'')};continue}
    if(/^\d{1,3}\s+\S/.test(t)&&!/output|cgst|sgst|igst|round off|less/i.test(t))out.warnings.push('Could not read the line: '+t);
  }
  if(!out.items.length)throw new Error('No item lines could be read from this invoice.');
  return out;
}
window.readInvoicePdf=async function(file){
  const buf=await file.arrayBuffer();
  const L=await pdfLines(buf);
  if(!L.length)throw new Error('This PDF has no text (it may be a scan or a photo). Use the invoice PDF exported from Tally.');
  const r=parse(L);r.fileName=file.name;return r;
};
window._invoiceParse={pdfLines,parse};
})();
