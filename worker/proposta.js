// Proposta de orçamento ao cliente (caso de estudo, dados fictícios).
//
// dadosProposta(v, calc): prepara a variável `proposta`, com os textos já formatados, que o formulário
//   "Rever a proposta antes de enviar" mostra como documento da Manuaço (componente HTML).
// gerarPdfProposta(ficheiro, p): gera o PDF com o mesmo conteúdo, que segue em anexo no email ao cliente.
//
// O cliente vê preços de venda por capítulo (custo x (1 + margem)); a margem e os custos internos
// só aparecem na caixa interna do formulário, nunca no PDF.

const fs = require('fs')
const path = require('path')
const PDFDocument = require('pdfkit')
const { fmt } = require('./materiais')
const { dadosFicha, dataPT } = require('./ficha-solucao')

const VERMELHO = '#E41B13'
const ESCURO = '#262626'
const CINZA = '#777777'
const LOGO = path.join(__dirname, 'imagens', 'logo-manuaco.png')

const euro = (n) => `${fmt(n, 2)} €`
const num = (v) => (v === null || v === undefined || v === '' ? 0 : Number(v))
const r2 = (n) => Math.round(n * 100) / 100
const PAGAMENTO = {
  '30-70': '30% na adjudicação e 70% na conclusão da obra',
  '50-50': '50% na adjudicação e 50% na conclusão da obra',
  '30-dias': '100% a 30 dias da data da fatura',
}

function somaDias(iso, dias) {
  const d = new Date(`${iso}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + dias)
  return d.toISOString().slice(0, 10)
}

function dadosProposta(v, calc) {
  const data = calc.data
  const ficha = dadosFicha(v, { numero: calc.numeroProposta, data })
  const custoTotal = num(calc.custoTotal)
  const k = custoTotal > 0 ? num(calc.valorTotal) / custoTotal : 1
  const fab = num(v.horasFabrico) * calc.custoHoraFabrico
  const mont = num(v.horasMontagem) * calc.custoHoraMontagem
  const nomesSubs = (v.linhasSubempreitadas || []).map((l) => String(l.nome || '').replace(/\s*\(.*$/, '')).filter(Boolean)

  const caps = [
    { descricao: 'Fornecimento de materiais', detalhe: 'Aço estrutural, revestimentos, fixações e consumíveis, conforme o mapa de quantidades', custo: num(v.custoMateriais) },
    { descricao: 'Fabrico em oficina', detalhe: `Corte, furação, soldadura e preparação de ${fmt(num(v.horasFabrico))} h`, custo: fab },
    { descricao: 'Montagem em obra', detalhe: `Equipa de montagem, ${fmt(num(v.horasMontagem))} h`, custo: mont },
    { descricao: 'Tratamento, transporte e elevação', detalhe: nomesSubs.length ? nomesSubs.map((n, i) => (i ? n.charAt(0).toLowerCase() + n.slice(1) : n)).join(', ') : 'Galvanização, transporte e meios de elevação', custo: num(v.custoSubempreitadas) },
  ].filter((c) => c.custo > 0)
  // Preço de venda por capítulo; o último acerta os cêntimos para a soma dar o valor total
  let acum = 0
  caps.forEach((c, i) => {
    c.valorNum = i === caps.length - 1 ? r2(num(calc.valorTotal) - acum) : r2(c.custo * k)
    acum = r2(acum + c.valorNum)
  })

  const validade = num(v.validadePropostaDias) || 30
  return {
    numero: calc.numeroCliente || calc.numeroProposta, // o que o cliente vê (sem versão)
    numeroInterno: calc.numeroProposta,
    data: dataPT(data),
    validaAte: dataPT(somaDias(data, validade)),
    tipo: ficha.tipo,
    titulo: ficha.titulo,
    subtitulo: ficha.subtitulo,
    cliente: ficha.cliente,
    contacto: ficha.contacto,
    local: ficha.local,
    pedidoId: ficha.pedidoId,
    prazo: v.prazoExecucaoDias ? `${v.prazoExecucaoDias} dias` : 'a acordar',
    // A data de início depende da adjudicação: a conclusão é dada em semanas após a adjudicação
    conclusao: ficha.prazoObra.aposAdj !== '-' ? `${ficha.prazoObra.aposAdj.replace('~', 'cerca de ')} após a adjudicação` : 'a acordar',
    peso: ficha.pesoT,
    area: ficha.area,
    solucao: v.descricaoSolucao || ficha.pedido,
    grupos: ficha.grupos.map((g) => ({ familia: g.familia, kg: g.kg, itens: g.itens.map(({ ref, designacao, qtd, un }) => ({ ref, designacao, qtd, un })) })),
    temOutros: ficha.temOutros,
    outros: ficha.outros.map(({ designacao, qtd, un }) => ({ designacao, qtd, un })),
    capitulos: caps.map((c) => ({ descricao: c.descricao, detalhe: c.detalhe, valor: euro(c.valorNum), custo: euro(c.custo) })),
    total: euro(num(calc.valorTotal)),
    pagamento: PAGAMENTO[v.condicoesPagamento] || v.condicoesPagamento || 'a acordar',
    validade: `${validade} dias`,
    observacoes: v.observacoesProposta || '',
    temObservacoes: Boolean(v.observacoesProposta),
    // Só para o comercial (caixa interna do formulário; não vai no PDF)
    interno: {
      custoTotal: euro(custoTotal),
      margem: `${fmt(num(v.margem), 1)} %`,
      lucro: euro(num(calc.valorTotal) - custoTotal),
      materiais: euro(num(v.custoMateriais)),
      subs: euro(num(v.custoSubempreitadas)),
      maoObra: euro(fab + mont),
      limite: euro(num(calc.limiteAprovacao)),
      excesso: num(calc.valorTotal) > num(calc.limiteAprovacao) ? `acima do limite em ${euro(num(calc.valorTotal) - num(calc.limiteAprovacao))}` : 'dentro do limite',
      fabrico: `${fmt(num(v.horasFabrico))} h x ${euro(calc.custoHoraFabrico)} = ${euro(fab)}`,
      montagem: `${fmt(num(v.horasMontagem))} h x ${euro(calc.custoHoraMontagem)} = ${euro(mont)}`,
      aprovacao: calc.motivoAprovacao ? `${calc.motivoAprovacao}: passou pela Administração` : `abaixo do limite de ${euro(calc.limiteAprovacao)}: não precisa de aprovação`,
      motivoAprovacao: calc.motivoAprovacao || '',
    },
  }
}

// Texto seguro para as fontes base do PDF (WinAnsi)
const t = (s) => String(s ?? '').replace(/[−–—]/g, '-').replace(/≈/g, '~').replace(/[“”]/g, '"').replace(/[‘’]/g, "'")

function gerarPdfProposta(ficheiro, p) {
  return new Promise((resolve, reject) => {
    const M = 50
    const doc = new PDFDocument({ size: 'A4', margins: { top: 50, bottom: 60, left: M, right: M }, bufferPages: true, displayTitle: true, info: { Title: `Proposta de orçamento ${p.numero} · Manuaço, SA`, Author: 'Manuaço, SA', Subject: t(p.titulo), Creator: 'Manuaço, SA' } })
    const out = fs.createWriteStream(ficheiro)
    out.on('finish', resolve)
    out.on('error', reject)
    doc.pipe(out)
    const W = doc.page.width - 2 * M
    const FIM = doc.page.height - 75

    const espaco = (h) => {
      if (doc.y + h > FIM) doc.addPage()
    }
    const seccao = (titulo) => {
      espaco(60)
      doc.moveDown(0.9)
      const y = doc.y
      doc.rect(M, y, 3, 14).fill(VERMELHO)
      doc.fillColor(ESCURO).font('Helvetica-Bold').fontSize(12).text(t(titulo), M + 10, y + 1)
      doc.moveDown(0.5)
    }

    // Cabeçalho
    if (fs.existsSync(LOGO)) doc.image(LOGO, M, 42, { height: 34 })
    else doc.font('Helvetica-Bold').fontSize(18).fillColor(VERMELHO).text('MANUAÇO', M, 48)
    doc.font('Helvetica-Bold').fontSize(11).fillColor(ESCURO).text('PROPOSTA DE ORÇAMENTO', M, 46, { width: W, align: 'right', characterSpacing: 1 })
    doc.font('Helvetica').fontSize(9).fillColor(CINZA).text(t(`${p.numero}  ·  ${p.data}`), M, 61, { width: W, align: 'right' })
    doc.rect(M, 86, W, 2).fill(VERMELHO)

    // Título da obra
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor(VERMELHO).text(t(p.tipo).toUpperCase(), M, 104, { characterSpacing: 1.2 })
    doc.font('Helvetica-Bold').fontSize(19).fillColor(ESCURO).text(t(p.titulo), M, doc.y + 3, { width: W })
    doc.font('Helvetica').fontSize(10).fillColor(CINZA).text(t(p.subtitulo), { width: W })

    // Quadro de dados
    const campos = [
      ['Cliente', p.cliente], ['Contacto', p.contacto],
      ['Local da obra', p.local], ['Referência do pedido', p.pedidoId],
      ['Prazo de execução', p.prazo], ['Conclusão da obra', p.conclusao],
    ]
    const yq = doc.y + 12
    const lin = 30
    const hq = Math.ceil(campos.length / 2) * lin + 12
    doc.roundedRect(M, yq, W, hq, 5).fill('#F4F4F4')
    campos.forEach(([k, val], i) => {
      const x = M + 14 + (i % 2) * (W / 2)
      const y = yq + 9 + Math.floor(i / 2) * lin
      doc.font('Helvetica').fontSize(7.5).fillColor(CINZA).text(k.toUpperCase(), x, y, { characterSpacing: 0.5 })
      doc.font('Helvetica-Bold').fontSize(10).fillColor(ESCURO).text(t(val), x, y + 10, { width: W / 2 - 24, height: 13, ellipsis: true })
    })
    doc.x = M
    doc.y = yq + hq + 4

    doc.font('Helvetica').fontSize(10).fillColor(ESCURO)
    doc.text(t(`Exmos. Senhores,\nNa sequência do vosso pedido, apresentamos a nossa proposta para a obra acima identificada, de acordo com a solução técnica e as condições que se seguem.`), M, doc.y + 12, { width: W, lineGap: 2 })

    // 1. Solução
    seccao('1. Âmbito e solução técnica')
    doc.font('Helvetica').fontSize(10).fillColor(ESCURO).text(t(p.solucao), M, doc.y, { width: W, align: 'justify', lineGap: 2 })

    // 2. Mapa de quantidades
    seccao('2. Mapa de quantidades')
    const cRef = 78
    const cQtd = 90
    const cDes = W - cRef - cQtd
    const cabecalho = () => {
      const y = doc.y
      doc.rect(M, y, W, 18).fill(ESCURO)
      doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#FFFFFF')
      doc.text('Ref.', M + 8, y + 5)
      doc.text('Designação', M + cRef, y + 5)
      doc.text('Quantidade', M + cRef + cDes, y + 5, { width: cQtd - 8, align: 'right' })
      doc.y = y + 18
    }
    const linha = (ref, des, qtd) => {
      doc.font('Helvetica').fontSize(9)
      const h = Math.max(16, doc.heightOfString(t(des), { width: cDes - 8 }) + 7)
      if (doc.y + h > FIM) {
        doc.addPage()
        cabecalho()
      }
      const y = doc.y
      doc.fillColor(CINZA).font('Helvetica-Bold').fontSize(8).text(t(ref), M + 8, y + 4, { width: cRef - 10 })
      doc.fillColor(ESCURO).font('Helvetica').fontSize(9).text(t(des), M + cRef, y + 4, { width: cDes - 8 })
      doc.text(t(qtd), M + cRef + cDes, y + 4, { width: cQtd - 8, align: 'right' })
      doc.moveTo(M, y + h).lineTo(M + W, y + h).lineWidth(0.5).strokeColor('#E6E6E6').stroke()
      doc.y = y + h
    }
    const familia = (nome, extra) => {
      if (doc.y + 34 > FIM) {
        doc.addPage()
        cabecalho()
      }
      const y = doc.y
      doc.rect(M, y, W, 16).fill('#FDECEB')
      doc.font('Helvetica-Bold').fontSize(8).fillColor(VERMELHO).text(t(nome).toUpperCase(), M + 8, y + 4.5, { characterSpacing: 0.5 })
      if (extra) doc.text(t(extra), M + cRef + cDes, y + 4.5, { width: cQtd - 8, align: 'right' })
      doc.y = y + 16
    }
    cabecalho()
    for (const g of p.grupos) {
      familia(g.familia, g.kg && g.kg !== '0' ? `${g.kg} kg` : '')
      for (const i of g.itens) linha(i.ref, i.designacao, `${i.qtd} ${i.un}`)
    }
    if (p.temOutros) {
      familia('Outros fornecimentos')
      for (const o of p.outros) linha('-', o.designacao, `${o.qtd} ${o.un}`)
    }
    doc.x = M

    // 3. Preço
    seccao('3. Preço')
    const cVal = 110
    for (const c of p.capitulos) {
      espaco(34)
      const y = doc.y
      doc.font('Helvetica-Bold').fontSize(10).fillColor(ESCURO).text(t(c.descricao), M + 8, y + 5, { width: W - cVal - 16 })
      doc.font('Helvetica').fontSize(8.5).fillColor(CINZA).text(t(c.detalhe), M + 8, doc.y + 1, { width: W - cVal - 16 })
      const yf = doc.y + 6
      doc.font('Helvetica-Bold').fontSize(10).fillColor(ESCURO).text(t(c.valor), M + W - cVal, y + 5, { width: cVal - 8, align: 'right' })
      doc.moveTo(M, yf).lineTo(M + W, yf).lineWidth(0.5).strokeColor('#E6E6E6').stroke()
      doc.y = yf
    }
    espaco(60)
    const yt = doc.y + 10
    doc.rect(M, yt, W, 40).fill(ESCURO)
    doc.rect(M, yt, 5, 40).fill(VERMELHO)
    doc.font('Helvetica-Bold').fontSize(9).fillColor('#BBBBBB').text('VALOR TOTAL DA PROPOSTA', M + 18, yt + 9, { characterSpacing: 0.8 })
    doc.font('Helvetica').fontSize(8).fillColor('#BBBBBB').text('IVA não incluído; acresce à taxa legal em vigor', M + 18, yt + 23)
    doc.font('Helvetica-Bold').fontSize(18).fillColor('#FFFFFF').text(t(p.total), M, yt + 11, { width: W - 16, align: 'right' })
    doc.x = M
    doc.y = yt + 40

    // 4. Condições
    seccao('4. Condições')
    const cond = [
      ['Pagamento', p.pagamento],
      ['Prazo de execução', `${p.prazo}, a contar da adjudicação e da aprovação dos desenhos de fabrico`],
      ['Validade da proposta', `${p.validade} (até ${p.validaAte})`],
      ['Exclusões', 'Fundações, trabalhos de construção civil, licenças e tudo o que não esteja expressamente indicado nesta proposta'],
    ]
    if (p.temObservacoes) cond.push(['Observações', p.observacoes])
    for (const [k, val] of cond) {
      doc.font('Helvetica').fontSize(9.5)
      const h = doc.heightOfString(t(val), { width: W - 140 }) + 8
      espaco(h)
      const y = doc.y
      doc.font('Helvetica-Bold').fontSize(9.5).fillColor(CINZA).text(t(k), M, y + 3, { width: 130 })
      doc.font('Helvetica').fontSize(9.5).fillColor(ESCURO).text(t(val), M + 140, y + 3, { width: W - 140 })
      doc.y = y + h
    }

    // Assinatura
    espaco(90)
    doc.font('Helvetica').fontSize(10).fillColor(ESCURO).text('Com os melhores cumprimentos,', M, doc.y + 18)
    const ya = doc.y + 38
    doc.moveTo(M, ya).lineTo(M + 190, ya).lineWidth(0.7).strokeColor('#999999').stroke()
    doc.font('Helvetica-Bold').fontSize(9.5).text('Pela Manuaço, SA', M, ya + 5)
    doc.font('Helvetica').fontSize(9).fillColor(CINZA).text('Responsável Comercial', M, doc.y + 1)

    // Rodapé em todas as páginas
    const r = doc.bufferedPageRange()
    for (let i = r.start; i < r.start + r.count; i++) {
      doc.switchToPage(i)
      doc.page.margins.bottom = 0
      const yb = doc.page.height - 45
      doc.moveTo(M, yb).lineTo(M + W, yb).lineWidth(0.5).strokeColor('#DADADA').stroke()
      doc.font('Helvetica').fontSize(7.5).fillColor('#999999')
      doc.text('Manuaço, SA  ·  Construções metálicas', M, yb + 6, { width: W / 2, lineBreak: false })
      doc.text(t(`${p.numero}  ·  Página ${i - r.start + 1} de ${r.count}`), M + W / 2, yb + 6, { width: W / 2, align: 'right', lineBreak: false })
    }
    doc.end()
  })
}

module.exports = { dadosProposta, gerarPdfProposta }
