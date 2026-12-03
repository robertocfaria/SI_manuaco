// Estimativa preliminar de custos, feita logo a seguir à consulta ao SIG.
//
// Usa a tabela de preços em precos.json (custo/hora, preço dos materiais, subempreitadas, margem)
// e as quantidades estimadas pelo SIG. Devolve variáveis com os mesmos nomes dos campos dos
// formulários seguintes, para virem já preenchidas (o utilizador pode sempre alterá-las):
//   estimativaPreliminar (Decidir se avança), horasFabrico/horasMontagem (Estimar horas),
//   custoMateriais/custoSubempreitadas (Registar cotações), margem/condicoesPagamento/
//   validadePropostaDias (Definir margem), descricaoSolucao/mapaQuantidades/listaMateriais/
//   pesoEstimadoKg/prazoExecucaoDias (Preparar solução).

const fs = require('fs')
const path = require('path')

const FICHEIRO_PRECOS = path.join(__dirname, 'precos.json')
const { tabelaMateriais, catalogoOpcoes } = require('./materiais')

const euro = (n) =>
  `${(Math.round(n * 100) / 100).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} €`
const fmt = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
const un = (u) => (u === 'm2' ? 'm²' : u)
const fmtQ = (i) => (i.unidade === 'un' || i.unidade === 'kg' ? fmt(i.quantidade) : String(i.quantidade).replace('.', ','))

function estimarOrcamento(sig) {
  const p = JSON.parse(fs.readFileSync(FICHEIRO_PRECOS, 'utf8'))
  const d = sig._detalhe

  // Materiais: a lista da solução tipo, com os preços do catálogo (stock.json)
  const lista = d.lista
  // Coisas fora do catálogo pedidas no email (ex.: portão seccionado), com preço de referência do precos.json
  const outrosMateriais = []
  for (const o of p.outrosFrequentes || []) {
    const m = d.texto.match(new RegExp(`(\\d+)?\\s*(?:${o.procurar})`, 'i'))
    if (m) outrosMateriais.push({ designacao: o.designacao, quantidade: m[1] ? Number(m[1]) : 1, unidade: o.unidade, precoUnitario: o.preco, nota: 'detetado no pedido' })
  }
  const custoOutros = outrosMateriais.reduce((a, o) => a + o.quantidade * o.precoUnitario, 0)
  const custoMateriais = lista.custoMateriais + custoOutros

  // Mão de obra
  const horasFabrico = (d.horasObra.corte || 0) + (d.horasObra.soldadura || 0) + (d.horasObra.pintura || 0)
  const horasMontagem = d.horasObra.montagem || 0
  const custoMaoObra = horasFabrico * p.custoHoraFabrico + horasMontagem * p.custoHoraMontagem

  // Subempreitadas: galvanização (se pedida), transporte e meios de elevação
  const s = p.subempreitadas
  const linhasSub = []
  if (lista.geometria.galvanizado) linhasSub.push({ servico: 'Galvanização', quantidade: Math.round(d.kg), unidade: 'kg', nome: `Galvanização a quente (${fmt(d.kg)} kg)`, total: d.kg * s.galvanizacaoPorKg })
  const viagens = Math.max(1, Math.ceil(d.kg / 1000 / s.toneladasPorViagem)) + 1
  linhasSub.push({ servico: 'Transporte', quantidade: viagens, unidade: 'viagem', nome: `Transporte para a obra (${viagens} viagens)`, total: viagens * s.transportePorViagem })
  linhasSub.push({ servico: 'Meios de elevação', quantidade: d.diasMontagem, unidade: 'dia', nome: `Meios de elevação em obra (${d.diasMontagem} dias)`, total: d.diasMontagem * s.elevacaoPorDia })
  const custoSubempreitadas = linhasSub.reduce((a, l) => a + l.total, 0)

  const custoTotal = custoMateriais + custoMaoObra + custoSubempreitadas
  const margem = p.margemPorOmissaoPct
  const arred = p.arredondarA || 1
  const estimativaPreliminar = Math.round((custoTotal * (1 + margem / 100)) / arred) * arred

  // Resumo para o formulário
  const L = []
  L.push(`> 💶 **Estimativa preliminar: ${euro(estimativaPreliminar)}** (sem IVA)  `)
  L.push(`> Custo estimado ${euro(custoTotal)} + margem de ${margem} %. Materiais com os preços do catálogo (stock.json); mão de obra e subempreitadas em precos.json.`)
  L.push('')
  L.push('| Rubrica | Quantidade | Preço unitário | Total |')
  L.push('|:---|---:|---:|---:|')
  // Materiais agrupados por família do catálogo
  const familias = {}
  for (const i of lista.itens) familias[i.familia] = (familias[i.familia] || 0) + i.total
  for (const [f, t] of Object.entries(familias)) L.push(`| Materiais: ${f} | | | ${euro(t)} |`)
  for (const o of outrosMateriais) L.push(`| ${o.designacao} | ${fmt(o.quantidade)} ${un(o.unidade)} | ${euro(o.precoUnitario)} | ${euro(o.quantidade * o.precoUnitario)} |`)
  L.push(`| Mão de obra de fabrico | ${fmt(horasFabrico)} h | ${euro(p.custoHoraFabrico)}/h | ${euro(horasFabrico * p.custoHoraFabrico)} |`)
  L.push(`| Mão de obra de montagem | ${fmt(horasMontagem)} h | ${euro(p.custoHoraMontagem)}/h | ${euro(horasMontagem * p.custoHoraMontagem)} |`)
  for (const l of linhasSub) L.push(`| ${l.nome} | | | ${euro(l.total)} |`)
  L.push(`| **Custo total** | | | **${euro(custoTotal)}** |`)
  L.push(`| Margem (${margem} %) | | | ${euro(custoTotal * margem / 100)} |`)
  L.push(`| **Valor estimado** _(arredondado)_ | | | **${euro(estimativaPreliminar)}** |`)
  L.push('')
  L.push(`_O detalhe dos materiais está no passo "Preparar a solução técnica". Os campos de horas, custos e margem dos passos seguintes vêm pré-preenchidos com estes valores._`)

  const r2 = (n) => Math.round(n * 100) / 100
  return {
    estimativaPreliminar,
    estimativaResumo: L.join('\n'),
    horasFabrico: Math.round(horasFabrico),
    horasMontagem: Math.round(horasMontagem),
    custoMateriais: r2(custoMateriais),
    custoSubempreitadas: r2(custoSubempreitadas),
    linhasSubempreitadas: linhasSub.map((l) => ({ ...l, total: r2(l.total) })),
    validadeCotacoesDias: p.validadeCotacoesDias || 30,
    margem,
    custoHoraFabrico: p.custoHoraFabrico,
    custoHoraMontagem: p.custoHoraMontagem,
    condicoesPagamento: p.condicoesPagamentoPorOmissao,
    validadePropostaDias: p.validadePropostaDias,
    prazoExecucaoDias: d.prazoExecucaoDias,
    mapaQuantidades: lista.itens
      .map((i) => `- ${i.ref} | ${i.designacao}: ${fmtQ(i)} ${un(i.unidade)}${i.kg ? ` (${fmt(i.kg)} kg)` : ''}`)
      .concat(outrosMateriais.map((o) => `- (fora do catálogo) | ${o.designacao}: ${o.quantidade} ${un(o.unidade)}`))
      .join('\n'),
    descricaoSolucao: lista.descricao,
    pesoEstimadoKg: Math.round(lista.kgAco),
    // Lista editável no formulário "Preparar a solução" (as opções vêm de todo o catálogo)
    outrosMateriais,
    listaMateriais: lista.itens.map((i) => ({ ref: i.ref, quantidade: i.quantidade, nota: i.nota || '' })),
    catalogoMateriais: catalogoOpcoes(),
    listaMateriaisResumo: tabelaMateriais(lista, euro),
  }
}

function precos() {
  return JSON.parse(fs.readFileSync(FICHEIRO_PRECOS, 'utf8'))
}

module.exports = { estimarOrcamento, precos }
