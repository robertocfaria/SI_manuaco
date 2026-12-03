// Compras e cotações (caso de estudo, dados fictícios).
//
// 1. comprasNecessarias(v): compara a lista de materiais da solução com o stock disponível (stock.json:
//    stock - reservado). Só o que falta é pedido aos fornecedores; o resto sai do armazém ao preço do catálogo.
// 2. receberCotacoes(v): "recebe" as cotações a partir da base de dados de cotações (cotacoes.json), onde está
//    o último preço que cada fornecedor e subempreiteiro cotou para cada artigo, artigo fora do catálogo e
//    serviço. Cada fornecedor cota as quantidades em falta; escolhe-se a melhor de cada família/serviço.
//    O que não tem nenhum fornecedor na base de dados fica "em falta" e vai para a tarefa manual
//    "Obter as cotações em falta" (cotacoesCompletas = false).
// 3. registarCotacoes(...): guarda as cotações recebidas em saida/cotacoes-recebidas.json (histórico).

const fs = require('fs')
const path = require('path')
const { lerStock, fmt, un } = require('./materiais')

const FICHEIRO = path.join(__dirname, 'cotacoes.json')
const euro = (n) => `${fmt(n, 2)} €`
const pct = (x) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${fmt(Math.abs(x) * 100, 1)} %`
const casas = (u) => (u === 'un' || u === 'kg' ? 0 : 1)

function lerBase() {
  const d = JSON.parse(fs.readFileSync(FICHEIRO, 'utf8'))
  d.porId = Object.fromEntries((d.fornecedores || []).map((f) => [f.id, f]))
  return d
}

// O que é preciso comprar: quantidade da solução menos o disponível em armazém
function comprasNecessarias(v) {
  const s = lerStock()
  const itens = []
  let custoStock = 0
  for (const l of v.listaMateriais || []) {
    const i = s.porRef[l.ref]
    const q = Number(l.quantidade) || 0
    if (!i || q <= 0) continue
    const doStock = Math.min(q, Math.max(0, i.disponivel || 0))
    const comprar = Math.round((q - doStock) * 100) / 100
    custoStock += doStock * (i.preco || 0)
    itens.push({ i, q, doStock, comprar })
  }
  const outros = (v.outrosMateriais || []).filter((o) => o && o.designacao && Number(o.quantidade) > 0)
  const linhas = itens
    .filter((x) => x.comprar > 0)
    .map((x) => `- ${x.i.ref} | ${x.i.designacao}: ${fmt(x.comprar, casas(x.i.unidade))} ${un(x.i.unidade)}`)
    .concat(outros.map((o) => `- (fora do catálogo) | ${o.designacao}: ${o.quantidade} ${o.unidade || 'un'}`))
  return {
    itens,
    outros,
    custoStock,
    mapaCompras: linhas.length ? linhas.join('\n') : '(todos os materiais estão disponíveis em armazém)',
    artigosStock: itens.filter((x) => x.comprar <= 0).length,
    artigosComprar: itens.filter((x) => x.comprar > 0).length + outros.length,
  }
}

// Compara as propostas de vários fornecedores para um bloco (família, artigo ou serviço)
function bloco(titulo, referencia, propostas, base) {
  const ordenadas = propostas.slice().sort((a, b) => a.valor - b.valor)
  const melhor = ordenadas[0]
  return {
    titulo,
    referencia: euro(referencia),
    melhorFornecedor: base.porId[melhor.id]?.nome || melhor.id,
    melhorValor: euro(melhor.valor),
    melhorDif: referencia ? pct(melhor.valor / referencia - 1) : '',
    propostas: ordenadas.map((p) => {
      const f = base.porId[p.id] || {}
      return {
        fornecedor: f.nome || p.id,
        respondeu: true,
        melhor: p === melhor,
        valor: euro(p.valor),
        dif: referencia ? pct(p.valor / referencia - 1) : '',
        prazo: f.prazoEntregaDias ? `${f.prazoEntregaDias} dias` : '-',
        validade: f.validadeDias ? `${f.validadeDias} dias` : '-',
      }
    }),
    _melhor: melhor,
  }
}

function receberCotacoes(v) {
  const base = lerBase()
  const compras = comprasNecessarias(v)
  const emFalta = []
  const blocosMat = []
  const blocosSub = []
  const escolhidos = []

  // Materiais do catálogo em falta, por família: cota quem tem preço para todos os artigos da família
  const familias = new Map()
  for (const x of compras.itens.filter((y) => y.comprar > 0)) {
    if (!familias.has(x.i.familia)) familias.set(x.i.familia, [])
    familias.get(x.i.familia).push(x)
  }
  for (const [familia, itens] of familias) {
    const referencia = itens.reduce((a, x) => a + x.comprar * (x.i.preco || 0), 0)
    const ids = new Set(itens.flatMap((x) => Object.keys(base.precos[x.i.ref]?.fornecedores || {})))
    const propostas = [...ids]
      .filter((id) => itens.every((x) => base.precos[x.i.ref]?.fornecedores?.[id] != null))
      .map((id) => ({ id, valor: itens.reduce((a, x) => a + x.comprar * base.precos[x.i.ref].fornecedores[id], 0) }))
    if (!propostas.length) {
      for (const x of itens) emFalta.push({ designacao: `${x.i.ref} | ${x.i.designacao}`, qtd: `${fmt(x.comprar, casas(x.i.unidade))} ${un(x.i.unidade)}`, referencia: euro(x.comprar * (x.i.preco || 0)), refNum: x.comprar * (x.i.preco || 0) })
      continue
    }
    const b = bloco(familia, referencia, propostas, base)
    blocosMat.push(b)
    escolhidos.push({ titulo: familia, ...b._melhor, referencia })
  }

  // Artigos fora do catálogo: procura-os na base de dados pela designação
  for (const o of compras.outros) {
    const q = Number(o.quantidade)
    const entrada = (base.foraCatalogo || []).find((e) => new RegExp(e.procurar, 'i').test(o.designacao) || e.designacao === o.designacao)
    const refUnit = Number(o.precoUnitario) || entrada?.precoReferencia || 0
    const propostas = Object.entries(entrada?.fornecedores || {}).map(([id, p]) => ({ id, valor: q * p }))
    if (!propostas.length) {
      emFalta.push({ designacao: o.designacao, qtd: `${o.quantidade} ${o.unidade || 'un'}`, referencia: refUnit ? euro(q * refUnit) : 'sem referência', refNum: q * refUnit })
      continue
    }
    const b = bloco(`${o.designacao} (${q} ${un(o.unidade || 'un')})`, q * refUnit, propostas, base)
    blocosMat.push(b)
    escolhidos.push({ titulo: o.designacao, ...b._melhor, referencia: q * refUnit })
  }

  // Subempreitadas (galvanização por kg, transporte por viagem, elevação por dia)
  let custoSubs = 0
  for (const l of v.linhasSubempreitadas || []) {
    const servico = l.servico || Object.keys(base.subempreitadas || {}).find((k) => (l.nome || '').startsWith(k))
    const q = Number(l.quantidade) || 0
    const tabela = base.subempreitadas?.[servico]
    const propostas = q > 0 ? Object.entries(tabela?.fornecedores || {}).map(([id, p]) => ({ id, valor: q * p })) : []
    if (!propostas.length) {
      emFalta.push({ designacao: l.nome, qtd: q ? `${q} ${l.unidade || ''}` : '-', referencia: euro(Number(l.total) || 0), refNum: Number(l.total) || 0, subempreitada: true })
      continue
    }
    const b = bloco(l.nome, Number(l.total) || 0, propostas, base)
    blocosSub.push(b)
    custoSubs += b._melhor.valor
    escolhidos.push({ titulo: l.nome, ...b._melhor, referencia: Number(l.total) || 0, subempreitada: true })
  }

  const totalCompras = escolhidos.filter((e) => !e.subempreitada).reduce((a, e) => a + e.valor, 0)
  const refCotada = escolhidos.reduce((a, e) => a + e.referencia, 0)
  const totalCotado = escolhidos.reduce((a, e) => a + e.valor, 0)
  const poupanca = refCotada - totalCotado
  const validade = escolhidos.map((e) => base.porId[e.id]?.validadeDias).filter(Boolean)
  const prazo = escolhidos.map((e) => base.porId[e.id]?.prazoEntregaDias).filter(Boolean)
  const custoMat = compras.custoStock + totalCompras
  const limpar = ({ _melhor, ...r }) => r
  const r2 = (n) => Math.round(n * 100) / 100
  const nPropostas = [...blocosMat, ...blocosSub].reduce((a, b) => a + b.propostas.length, 0)
  const refFalta = emFalta.reduce((a, e) => a + e.refNum, 0)

  return {
    cotacoes: {
      pedidas: String(nPropostas + emFalta.length),
      recebidas: String(nPropostas),
      materiais: blocosMat.map(limpar),
      temCompras: blocosMat.length > 0,
      temSubs: blocosSub.length > 0,
      subempreitadas: blocosSub.map(limpar),
      totalMateriais: euro(totalCompras),
      totalSubs: euro(custoSubs),
      total: euro(totalCotado),
      referencia: euro(refCotada),
      poupanca: `${poupanca >= 0 ? 'poupança de' : 'acima da referência em'} ${euro(Math.abs(poupanca))}`,
      prazoEntrega: prazo.length ? `${Math.max(...prazo)} dias` : '-',
      custoStock: euro(compras.custoStock),
      artigosStock: String(compras.artigosStock),
      artigosComprar: String(compras.artigosComprar),
      custoMateriaisTotal: euro(custoMat),
      custoGlobal: euro(custoMat + custoSubs),
      temFalta: emFalta.length > 0,
      emFalta: emFalta.map(({ refNum, ...e }) => e),
      referenciaFalta: euro(refFalta),
      dataBase: base.dataAtualizacao || '',
    },
    cotacoesCompletas: emFalta.length === 0,
    valorCotacoesEmFalta: emFalta.length ? r2(refFalta) : 0,
    custoMateriais: r2(custoMat),
    custoSubempreitadas: r2(custoSubs),
    validadeCotacoesDias: validade.length ? Math.min(...validade) : 30,
    fornecedoresConsultados: escolhidos.map((e) => `${base.porId[e.id]?.nome || e.id}: ${e.titulo}, ${euro(e.valor)}`).join('\n'),
    _escolhidos: escolhidos.map((e) => ({ titulo: e.titulo, fornecedor: base.porId[e.id]?.nome || e.id, email: base.porId[e.id]?.email, valor: r2(e.valor), referencia: r2(e.referencia) })),
  }
}

// Histórico das cotações recebidas (a "base de dados" do que foi cotado em cada pedido)
function registarCotacoes(pasta, registo) {
  const ficheiro = path.join(pasta, 'cotacoes-recebidas.json')
  let lista = []
  try {
    lista = JSON.parse(fs.readFileSync(ficheiro, 'utf8'))
  } catch (e) {
    lista = []
  }
  lista.push(registo)
  fs.writeFileSync(ficheiro, JSON.stringify(lista, null, 2))
  return ficheiro
}

module.exports = { comprasNecessarias, receberCotacoes, registarCotacoes }
