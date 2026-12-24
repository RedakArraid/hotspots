import PDFDocument from 'pdfkit'

export interface PdfTable { title: string; head: string[]; rows: string[][]; right?: number[] }

/** Rapport A4 : un titre, des chiffres clés et des tableaux qui passent d'une page à l'autre. */
export function pdfReport(title: string, subtitle: string, figures: [string, string][], tables: PdfTable[], footer: string): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margin: 48, bufferPages: true, info: { Title: title } })
  const chunks: Buffer[] = []
  doc.on('data', (c: Buffer) => chunks.push(c))
  const done = new Promise<Buffer>((resolve, reject) => { doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject) })
  // Les polices de base n'ont que l'alphabet latin d'Europe de l'Ouest.
  const clean = (s: string) => s.replace(/[\u202f\u00a0]/g, ' ').replace(/[^\x20-\x7e\u00a1-\u00ff’‘“”–—•…œŒ€]/g, '?')
  const width = doc.page.width - 96
  const bottom = () => doc.page.height - 72

  doc.font('Helvetica-Bold').fontSize(20).fillColor('#232d6b').text(clean(title), 48, 48)
  doc.font('Helvetica').fontSize(11).fillColor('#565b7c').text(clean(subtitle)).moveDown(1)
  const y = doc.y, w = width / figures.length
  figures.forEach(([label, value], i) => {
    doc.font('Helvetica').fontSize(9).fillColor('#565b7c').text(clean(label), 48 + i * w, y, { width: w - 8 })
    doc.font('Helvetica-Bold').fontSize(15).fillColor('#161a35').text(clean(value), 48 + i * w, y + 13, { width: w - 8 })
  })
  doc.y = y + 48

  for (const t of tables) {
    if (!t.rows.length) continue
    if (doc.y > bottom() - 70) doc.addPage()
    doc.font('Helvetica-Bold').fontSize(13).fillColor('#161a35').text(clean(t.title), 48, doc.y).moveDown(0.4)
    const size = t.head.map((h, i) => Math.min(40, Math.max(h.length, ...t.rows.slice(0, 300).map((r) => r[i]!.length)) + 2))
    const sum = size.reduce((a, b) => a + b, 0)
    const cols = size.map((s) => s / sum * width)
    const line = (cells: string[], bold: boolean) => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9).fillColor(bold ? '#565b7c' : '#161a35')
      const top = doc.y
      let x = 48
      cells.forEach((c, i) => { doc.text(clean(c), x, top, { width: cols[i]! - 6, height: 11, ellipsis: true, lineBreak: false, align: t.right?.includes(i) ? 'right' : 'left' }); x += cols[i]! })
      doc.y = top + 16
      doc.moveTo(48, doc.y - 4).lineTo(48 + width, doc.y - 4).lineWidth(0.5).strokeColor('#dfe2ee').stroke()
    }
    line(t.head, true)
    for (const r of t.rows) {
      if (doc.y > bottom()) { doc.addPage(); line(t.head, true) }
      line(r, false)
    }
    doc.y += 14
  }
  const pages = doc.bufferedPageRange().count
  for (let i = 0; i < pages; i++) {
    doc.switchToPage(i)
    doc.page.margins.bottom = 0
    doc.font('Helvetica').fontSize(8).fillColor('#565b7c').text(clean(`${footer} · page ${i + 1} sur ${pages}`), 48, doc.page.height - 36, { width, lineBreak: false })
  }
  doc.end()
  return done
}
