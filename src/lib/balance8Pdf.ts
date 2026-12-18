import { jsPDF } from "jspdf";
import { groups, headings, type Balance } from "./balance8.ts";

const ink = "#142B38", gray = "#435968", teal = "#00635C", light = "#E1EFEB", fog = "#F2F6F7", white = "#FFFFFF";

export function balancePdf(b: Balance) {
  const pdf = new jsPDF({ orientation: "landscape", unit: "pt", format: "a4", compress: true });
  const left = 24, right = pdf.internal.pageSize.getWidth() - left, width = right - left;
  const title = "Balance general de ocho columnas";
  pdf.setProperties({ title: title + " - " + b.period, author: "Climactiva CRM" });
  function fill(x: number, y: number, w: number, h: number, color: string) {
    pdf.setFillColor(color).rect(x, y, w, h, "F");
  }
  function line(x: number, y: number, x2: number, y2: number, color = "#C8D5DB") {
    pdf.setDrawColor(color).setLineWidth(0.5).line(x,y,x2,y2);
  }
  function text(x: number, y: number, value: string, size = 9, bold = false, color = ink,
    align: "left" | "right" | "center" = "left", max = width) {
    pdf.setFont("helvetica", bold ? "bold" : "normal").setFontSize(size).setTextColor(color);
    const needed = pdf.getTextWidth(value);
    if (needed > max) pdf.setFontSize(size * max / needed);
    pdf.text(value, x, y, { align });
  }
  function wrap(value: string, w: number, size: number, bold = false): string[] {
    pdf.setFont("helvetica", bold ? "bold" : "normal").setFontSize(size);
    return pdf.splitTextToSize(value, w);
  }
  function header(label: string) {
    text(left,23,b.company.toLocaleUpperCase("es-CL") + "     RUT " + b.rut,10,true,ink,"left",width - 160);
    text(right,23,"PROVISORIO  /  USO INTERNO",8.5,true,teal,"right");
    line(left,30,right,30,teal);
    pdf.setFont("times","normal").setFontSize(19).setTextColor(ink).text(label,left,52);
    text(right,49,b.period,10,true,ink,"right",width / 2);
    text(right,62,"Cifras en pesos chilenos (CLP)",9,false,gray,"right");
  }
  const edges = [left];
  for (const n of [38,187,78,78,71,71,71,71,64]) edges.push(edges[edges.length-1] + n);
  edges.push(right);
  function columns() {
    header(title);
    if (b.tax?.declared) text(left,65,b.tax.declared.caption,8.5,true,teal,"left",width-155);
    fill(left,72,width,16,ink);
    fill(left,88,width,16,"#E4EBEE");
    groups.forEach((label, i) => {
      text((edges[2*i]+edges[2*i+2])/2,83,label.toUpperCase(),8,true,white,"center");
      if (i) line(edges[i*2],75,edges[i*2],85);
    });
    headings.forEach((label,i) => text(i<2 ? edges[i]+4 : (edges[i]+edges[i+1])/2,99,label,8,true,ink,i<2 ? "left" : "center"));
    return 104;
  }
  function numbers(y: number, values: number[], bold = false, color = ink) {
    values.forEach((v,j) => {
      if (v) text(edges[j+3]-4,y,b.format(v),8,bold,color,"right",edges[j+3]-edges[j+2]-8);
    });
  }
  let y = columns();
  const bottom = 539;
  b.rows.forEach((row, i) => {
    const names = wrap(row.name,edges[2]-edges[1]-8,8);
    const height = 11.55 + (names.length - 1) * 9.6;
    if (y + height + (i === b.rows.length - 1 ? 50 : 0) > bottom) {
      pdf.addPage();
      y = columns();
    }
    if (i % 2) fill(left,y,width,height,fog);
    if (i && b.rows[i-1].code[0] !== row.code[0]) line(left,y,right,y);
    for (const col of [2,4,6,8]) line(edges[col],y,edges[col],y+height);
    text(left+4,y+8.6,row.code,8,false,gray,"left",edges[1]-left-8);
    names.forEach((name,j) => text(edges[1]+4,y+8.6+9.6*j,name,8));
    numbers(y+8.6,row.values);
    y += height;
  });
  b.footer.forEach((row,i) => {
    const color = [ink,teal,white][i];
    fill(left,y,width,16,[fog,light,ink][i]);
    text(left+4,y+11,row.name,9,true,color);
    numbers(y+11,row.values,true,color);
    y += 16;
  });
  text(left,551,"El pasivo incluye el patrimonio. Las celdas sin monto equivalen a cero. Se conserva la precisión del Libro Mayor.",8.5,false,gray);
  function notePage() {
    pdf.addPage();
    header("Notas al balance provisorio");
  }
  notePage();
  const start = left + 375, noteWidth = right - start;
  function section(x: number, top: number, w: number, label: string) {
    text(x,top,label,12,true,teal);
    line(x,top+7,x+w,top+7,teal);
  }
  function summary(label: string, top: number, rows: [string,number][], description: string) {
    section(left,top,345,label);
    let p = top + 16;
    rows.forEach(([name, value],i) => {
      const last = i === rows.length-1;
      if (last || i%2===0) fill(left,p,345,21,last ? light : fog);
      text(left+5,p+14,name,10,last || i===2);
      text(left+340,p+14,b.money(value),10,last || i===2,ink,"right",135);
      p += 21;
    });
    wrap(description,345,9.5).forEach((s,i) => text(left,p+16+13*i,s,9.5,false,gray));
  }
  summary("Cómo se determinó el resultado",92,b.income,
    "El resultado contable puede variar con los ajustes de cierre. No equivale al dinero disponible ni a la renta líquida imponible.");
  summary("Bancos y medios de pago en pesos",315,b.treasury,b.bankNote);
  section(start,92,noteWidth,"Partidas por revisar");
  let pos = 118;
  const notes = b.notes.length ? b.notes : [{title:"Revisión del período",body:"No se identificaron saldos sujetos a las alertas del informe. Corresponde comprobar los respaldos antes del cierre."}];
  for (const note of notes) {
    const labels = wrap(note.title,noteWidth,10.3,true);
    const body = wrap(note.body,noteWidth,9.6);
    if (pos + labels.length*13 + body.length*12 > 515) {
      notePage();
      section(start,92,noteWidth,"Partidas por revisar (continuación)");
      pos = 118;
    }
    for (const label of labels) { text(start,pos,label,10.3,true); pos+=13; }
    for (const phrase of body) { text(start,pos,phrase,9.6,false,gray); pos+=12; }
    pos += 9;
  }
  if (b.tax) {
    const {headings,rows,notes,lines}=b.tax;
    const widths=[49,67,62,70,70,70,69,60,65,61,60,90];
    for(let offset=0;offset<rows.length;offset+=12) {
      pdf.addPage();
      header("Conciliación tributaria mensual");
      fill(left,78,width,20,ink);
      let x=left;
      headings.forEach((label,i)=>{
        text(x+widths[i]/2,91,label,8,true,white,"center",widths[i]-5);
        x+=widths[i];
      });
      let py=98;
      for(const row of rows.slice(offset,offset+12)){
        if((py-98)%34===0)fill(left,py,width,17,fog);
        x=left;
        row.forEach((value,i)=>{
          const numeric=typeof value==="number";
          const label=numeric?value.toLocaleString("es-CL",{maximumFractionDigits:4}):value??"s/i";
          text(numeric?x+widths[i]-4:x+4,py+11,label,8,i===0,i===0?teal:ink,numeric?"right":"left",widths[i]-7);
          x+=widths[i];
        });
        py+=17;
      }
      py+=14;
      text(left,py,"s/i: sin información de respaldo. Cifras en pesos chilenos.",8.5,false,gray);
      py+=17;
      for (const note of notes) {
        text(left,py,note.title,10,true,teal);
        py+=13;
        for (const part of wrap(note.body,width,9)){text(left,py,part,9);py+=11;}
        py+=6;
      }
      for(const phrase of lines) {
        for(const part of wrap(phrase,width,8.7)){text(left,py,part,8.7,false,gray);py+=11;}
      }
    }
  }
  const count = pdf.getNumberOfPages();
  for (let i=1; i<=count; i++) {
    pdf.setPage(i);
    line(left,563,right,563);
    text(left,577,"CRM Climactiva    /    Finanzas y Contabilidad    /    " + b.period,8,false,gray);
    text(right,577,i + " / " + count,8,true,teal,"right");
    if (i===count) {
      line(left,522,right,522);
      text(left,538,"Alcance del informe",9,true);
      text(left,552,"La cuadratura verifica la igualdad de las sumas. No acredita la conciliación de las cuentas ni constituye un dictamen de auditoría.",9,false,gray);
    }
  }
  return pdf;
}
