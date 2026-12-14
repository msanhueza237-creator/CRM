import { parseCompact, type TaxForm } from "./monthlyVat";

export async function extractTaxForms(file: File, rut: string) {
  if (!file.name.toLowerCase().endsWith(".pdf") || file.size>30*1024*1024) throw Error("Selecciona un PDF de hasta 30 MB.");
  const pdfjs=await import("pdfjs-dist/legacy/build/pdf.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc=(await import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url")).default;
  const data=await file.arrayBuffer();
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",data)), n=>n.toString(16).padStart(2,"0")).join("");
  const task=pdfjs.getDocument({data,disableFontFace:true,verbosity:0});
  const forms: TaxForm[]=[], errors:string[]=[];
  try {
    const pdf=await task.promise;
    if (pdf.numPages>120) throw Error("El PDF supera las 120 páginas.");
    for(let page=1;page<=pdf.numPages;page++) {
      const sheet=await pdf.getPage(page);
      const items=(await sheet.getTextContent()).items.flatMap(i=>"str" in i?[i.str]:[]);
      sheet.cleanup();
      try {
        const form=parseCompact(items,rut,hash,page);
        if (form) forms.push(form);
      } catch(e) {
        const message=e instanceof Error ? e.message : "Formato no compatible.";
        if (message.includes("RUT")) throw Error(message);
        const period=items.join(" ").match(/\[15\]\s*(\d{4})(\d{2})\b/);
        errors.push("Pág. "+page+(period?" · "+period[1]+"-"+period[2]:"")+": "+message);
      }
    }
    if(!forms.length && !errors.length) throw Error("No se identificaron F29 compactos con texto en el PDF.");
    return {forms:forms.sort((a,b)=>a.month.localeCompare(b.month)),errors};
  } finally { await task.destroy(); }
}
