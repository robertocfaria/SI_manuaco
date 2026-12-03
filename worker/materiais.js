// Lista de materiais (mapa de quantidades) pré-calculada a partir do tipo de obra e das medidas do pedido.
//
// - O catálogo e o stock vêm de stock.json (SIG simulado).
// - Para cada tipo de trabalho há uma "solução tipo" (abaixo) que diz que materiais se usam
//   normalmente e como se calculam as quantidades a partir das medidas.
// - Para cada material, confirma o stock disponível (stock - reservado para as encomendas em curso).
// O resultado alimenta o SIG (peso, falta de material), a estimativa de custos e o formulário
// "Preparar a solução técnica e o mapa de quantidades" (lista editável já preenchida).

const fs = require('fs')
const path = require('path')

const FICHEIRO_STOCK = path.join(__dirname, 'stock.json')

function lerStock() {
  const d = JSON.parse(fs.readFileSync(FICHEIRO_STOCK, 'utf8'))
  const porRef = {}
  for (const i of d.itens) {
    i.disponivel = Math.max(0, (i.stock || 0) - (i.reservado || 0))
    porRef[i.ref] = i
  }
  return { ...d, porRef }
}

const num = (s) => Number(String(s).replace(',', '.'))
const fmt = (n, casas = 0) =>
  (Math.round(n * 10 ** casas) / 10 ** casas).toFixed(casas).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
const un = (u) => (u === 'm2' ? 'm²' : u)

// Perfis por vão (pórticos de alma cheia), quando o cliente não indica os perfis
const PERFIS_POR_VAO = [
  { ateVao: 12, pilar: 'PER-HEA200', viga: 'PER-IPE300', madre: 'MAD-Z160' },
  { ateVao: 16, pilar: 'PER-HEA240', viga: 'PER-IPE360', madre: 'MAD-Z200' },
  { ateVao: 20, pilar: 'PER-HEA300', viga: 'PER-IPE450', madre: 'MAD-Z200' },
  { ateVao: 25, pilar: 'PER-HEB300', viga: 'PER-IPE500', madre: 'MAD-Z250' },
  { ateVao: 999, pilar: 'PER-HEB340', viga: 'PER-IPE550', madre: 'MAD-Z250' },
]

// Lê as medidas do texto do pedido (com valores por omissão quando faltam)
function geometria(texto) {
  const t = String(texto || '')
  const g = { origem: [] }
  const m = t.match(/(\d+(?:[.,]\d+)?)\s*m?\s*[x×]\s*(\d+(?:[.,]\d+)?)\s*m\b/i)
  if (m) {
    const a = num(m[1]), b = num(m[2])
    g.comprimento = Math.max(a, b)
    g.vao = Math.min(a, b)
    g.origem.push(`${fmt(g.comprimento)} m x ${fmt(g.vao)} m`)
  } else {
    const area = t.match(/(\d[\d.]*(?:,\d+)?)\s*(?:m2|m²)/i)
    const A = area ? num(area[1].replace(/\.(?=\d{3}\b)/g, '')) : 500
    g.vao = Math.min(20, Math.round(Math.sqrt(A / 1.5)))
    g.comprimento = Math.round(A / g.vao)
    g.origem.push(area ? `área de ${fmt(A)} m² (vão assumido ${g.vao} m)` : 'sem medidas no pedido: 500 m² assumidos')
  }
  const pd = t.match(/p[ée][\s-]*direito(?:\s+livre)?(?:\s+de)?\s*(\d+(?:[.,]\d+)?)\s*m/i) || t.match(/altura(?:\s+livre)?(?:\s+de)?\s*(\d+(?:[.,]\d+)?)\s*m/i)
  g.peDireito = pd ? num(pd[1]) : 7
  if (!pd) g.origem.push('pé-direito assumido 7 m')
  const af = t.match(/(?:afastad|espa[çc]ad|afastamento)[a-z]*\s*(?:de|a cada|entre)?\s*(\d+(?:[.,]\d+)?)\s*m/i)
  g.afastamento = af ? num(af[1]) : 6
  const np = t.match(/(\d+)\s*p[óo]rticos/i)
  g.porticos = np ? Number(np[1]) : Math.round(g.comprimento / g.afastamento) + 1
  if (!np && !af) g.origem.push(`pórticos a cada 6 m (assumido)`)
  g.area = g.comprimento * g.vao
  g.cobertura = /cobertura|painel|sandwich|telhado/i.test(t)
  g.fachada = /fachada|revestimento lateral|paredes? em painel/i.test(t)
  g.galvanizado = /galvaniz/i.test(t)
  g.pintura = !/sem pintura/i.test(t)
  g.metrosLineares = (() => {
    const ml = t.match(/(\d+(?:[.,]\d+)?)\s*(?:m\b|metros)(?:\s+lineares)?\s+de\s+(?:guarda|corrim|vedação|gradeamento)/i) || t.match(/(?:guarda|corrim|vedação|gradeamento)[^.\n]{0,40}?(\d+(?:[.,]\d+)?)\s*m\b/i)
    return ml ? num(ml[1]) : null
  })()
  return g
}

// Perfis indicados pelo cliente (ex.: "pilares HEA 300, vigas IPE 450, madres Z200") têm prioridade
function perfisPedidos(texto, base) {
  const t = String(texto || '').toUpperCase()
  const r = { ...base }
  const he = t.match(/\b(HE[AB])\s*(\d{3})\b/)
  if (he) r.pilar = `PER-${he[1]}${he[2]}`
  const ipe = t.match(/\bIPE\s*(\d{3})\b/)
  if (ipe) r.viga = `PER-IPE${ipe[1]}`
  const z = t.match(/\bZ\s*(\d{3})\b/)
  if (z) r.madre = `MAD-Z${z[1]}`
  return r
}

// Soluções tipo: devolvem [ref, quantidade, nota]
const SOLUCOES = {
  'estrutura-metalica': (g, texto) => {
    const base = PERFIS_POR_VAO.find((p) => g.vao <= p.ateVao)
    const p = perfisPedidos(texto, base)
    const n = g.porticos
    const L = g.comprimento, B = g.vao, H = g.peDireito, a = L / Math.max(1, n - 1)
    const linhasMadre = Math.ceil(B / 1.5) + 1
    const linhasFachada = Math.ceil(H / 1.8)
    const perimetro = 2 * (L + B)
    const diagCob = Math.sqrt(a * a + (B / 2) ** 2)
    const diagFach = Math.sqrt(a * a + H * H)
    const lista = [
      [p.pilar, 2 * n * H, `pilares: ${n} pórticos x 2 x ${fmt(H, 1)} m`],
      [p.viga, n * B * 1.01, `travessas: ${n} pórticos x ${fmt(B, 1)} m (inclinação ~6%)`],
      [p.madre, linhasMadre * L * 1.03, `madres de cobertura: ${linhasMadre} linhas x ${fmt(L, 1)} m`],
      ['MAD-Z160', linhasFachada * perimetro * 1.03, `madres de fachada: ${linhasFachada} linhas x ${fmt(perimetro, 1)} m`],
      ['TUB-Q60x4', 3 * L, 'travamento longitudinal (beirados e cumeeira)'],
      ['VAR-M16', 4 * 2 * diagCob + 4 * 2 * diagFach, 'contraventamento em X (2 vãos na cobertura e nas fachadas)'],
      ['CHA-20', 2 * n * 0.45 * 0.45 * 0.02 * 7850, `chapas de base: ${2 * n} x 450 x 450 x 20 mm`],
      ['CHA-15', 0, 'chapas de ligação (joelhos, cumeeira, gussets): 8% do peso dos perfis'],
      ['FIX-CH24', 4 * 2 * n, `chumbadouros: 4 por pilar`],
      ['FIX-M20x60', 24 * n, 'ligações aparafusadas dos pórticos: 24 por pórtico'],
      ['FIX-M16x50', 4 * (linhasMadre * n + linhasFachada * 2 * (n + 2)), 'fixação de madres: 4 por apoio'],
      ['CON-ARAME', 0, 'consumível de soldadura: ~1% do peso'],
    ]
    if (g.cobertura) {
      lista.push(['REV-PS40C', g.area * 1.08, `painel de cobertura: ${fmt(g.area)} m² + 8% sobreposições`])
      lista.push(['REV-RUFO', 2 * L + 2 * B, 'rufos de cumeeira e remates'])
      lista.push(['REV-CAL', 2 * L, 'caleiras nos dois beirados'])
    }
    if (g.fachada) lista.push(['REV-PS40F', perimetro * H * 0.95, `painel de fachada: ${fmt(perimetro, 1)} m x ${fmt(H, 1)} m (menos vãos)`])
    if (g.cobertura || g.fachada) lista.push(['FIX-AUTO', ((g.cobertura ? g.area : 0) + (g.fachada ? perimetro * H : 0)) * 3, 'parafusos de painel: 3 por m²'])
    return { lista, descricao: `Estrutura metálica em ${n} pórticos de alma cheia (pilares ${refCurta(p.pilar)}, travessas ${refCurta(p.viga)}), vão de ${fmt(B, 1)} m, comprimento de ${fmt(L, 1)} m e pé-direito de ${fmt(H, 1)} m. Madres ${refCurta(p.madre)} na cobertura e Z 160 nas fachadas, travamento longitudinal em tubo 60 x 60 e contraventamento em X com varão M16. Ligações aparafusadas (classe 8.8) e chapas de base com chumbadouros M24.` }
  },
  'cobertura-fachada': (g) => {
    const L = g.comprimento, B = g.vao
    const linhas = Math.ceil(B / 1.5) + 1
    const lista = [
      ['MAD-Z200', linhas * L * 1.03, `madres: ${linhas} linhas x ${fmt(L, 1)} m`],
      ['REV-PS40C', g.area * 1.08, `painel de cobertura: ${fmt(g.area)} m² + 8%`],
      ['REV-RUFO', 2 * (L + B), 'rufos e remates'],
      ['REV-CAL', 2 * L, 'caleiras'],
      ['FIX-AUTO', g.area * 3, 'parafusos de painel: 3 por m²'],
      ['FIX-M16x50', 4 * linhas * Math.ceil(L / 6 + 1), 'fixação de madres'],
      ['CAN-L60x6', 2 * L, 'apoios e remates de madres'],
    ]
    return { lista, descricao: `Cobertura em painel sandwich de 40 mm sobre madres Z 200 a cada 1,5 m, com rufos, remates e caleiras, numa área de ${fmt(g.area)} m².` }
  },
  serralharia: (g) => {
    const ml = g.metrosLineares || 30
    const lista = [
      ['TUB-Q40x3', ml * 2 * 1.05, `corrimão e travessa inferior: 2 x ${fmt(ml)} m`],
      ['TUB-Q60x4', Math.ceil(ml / 1.5 + 1) * 1.2, 'prumos a cada 1,5 m (1,2 m cada)'],
      ['VAR-R12', ml * 8 * 1.0, 'balaústres verticais a cada 12 cm'],
      ['CHA-8', Math.ceil(ml / 1.5 + 1) * 0.15 * 0.15 * 0.008 * 7850, 'chapas de fixação dos prumos'],
      ['FIX-M16x50', Math.ceil(ml / 1.5 + 1) * 4, 'buchas/parafusos de fixação: 4 por prumo'],
      ['CON-ARAME', 0, 'consumível de soldadura: ~1% do peso'],
    ]
    return { lista, descricao: `Guarda metálica em tubo quadrado (corrimão 40 x 40, prumos 60 x 60 a cada 1,5 m) com balaústres em varão de 12 mm, numa extensão de ${fmt(ml)} m.${g.metrosLineares ? '' : ' (Extensão assumida: confirmar com o cliente.)'}` }
  },
  caldeiraria: (g) => {
    const lista = [
      ['CHA-10', g.area * 0.35 * 78.5, 'virolas e fundos em chapa de 10 mm'],
      ['CAN-L80x8', Math.sqrt(g.area) * 8, 'reforços e anéis'],
      ['PER-UPN160', Math.sqrt(g.area) * 4, 'apoios/berços'],
      ['CON-ARAME', 0, 'consumível de soldadura: ~1,5% do peso'],
    ]
    return { lista, descricao: `Equipamento de caldeiraria em chapa S275 de 10 mm, com reforços em cantoneira e apoios em UPN 160. Dimensões a confirmar com o desenho do cliente.` }
  },
}
SOLUCOES.outro = SOLUCOES['estrutura-metalica']
const refCurta = (ref) => ref.replace(/^[A-Z]+-/, '').replace(/^(HEA|HEB|IPE|UPN|Z|C)(\d)/, '$1 $2')

function gerarListaMateriais(v) {
  const stock = lerStock()
  const texto = [v.descricaoPedido, v.emailTexto, v.historicoRespostas].filter(Boolean).join('\n')
  const tipo = SOLUCOES[v.tipoTrabalho] ? v.tipoTrabalho : 'outro'
  const g = geometria(texto)
  const { lista, descricao } = SOLUCOES[tipo](g, texto)

  const itens = []
  const acrescentar = (ref, qtd, nota) => {
    const s = stock.porRef[ref]
    if (!s) return
    const casas = s.unidade === 'un' ? 0 : s.unidade === 'kg' ? 0 : 1
    const quantidade = s.unidade === 'un' ? Math.ceil(qtd) : Math.ceil(qtd * 10 ** casas) / 10 ** casas
    if (quantidade <= 0) return
    const kg = quantidade * (s.kgPorUnidade || 0)
    itens.push({
      ref, designacao: s.designacao, familia: s.familia, unidade: s.unidade, quantidade, kg,
      precoUnitario: s.preco, total: quantidade * s.preco,
      disponivel: s.disponivel, falta: Math.max(0, quantidade - s.disponivel), reposicaoDias: s.reposicaoDias,
      localizacao: s.localizacao, nota,
    })
  }
  for (const [ref, qtd, nota] of lista) if (qtd > 0) acrescentar(ref, qtd, nota)
  // Itens calculados em percentagem do peso
  const kgPerfis = itens.filter((i) => /^(PER|MAD|TUB|CAN|VAR|CHA)-/.test(i.ref)).reduce((a, i) => a + i.kg, 0)
  const pct = (ref, p, nota) => lista.some(([r, q]) => r === ref && q === 0) && acrescentar(ref, kgPerfis * p, nota)
  pct('CHA-15', 0.08, lista.find(([r]) => r === 'CHA-15')?.[2])
  pct('CON-ARAME', tipo === 'caldeiraria' ? 0.015 : 0.01, lista.find(([r]) => r === 'CON-ARAME')?.[2])
  // Pintura (se não for só galvanizado): ~ 25 m² por tonelada, 2 demãos, 8 m²/L
  const kgAco = itens.filter((i) => !/^REV-|^FIX-AUTO|^CON-/.test(i.ref)).reduce((a, i) => a + i.kg, 0)
  if (g.pintura) {
    const m2 = (kgAco / 1000) * 25
    acrescentar('PIN-PRIM', (m2 * 1) / 8, `primário: ${fmt(m2)} m² de superfície, 1 demão`)
    if (!g.galvanizado) acrescentar('PIN-ESM', (m2 * 1) / 8, 'esmalte de acabamento, 1 demão')
    else acrescentar('PIN-ESM', (m2 * 1) / 8, 'acabamento sobre galvanização (duplex), 1 demão')
  }

  const kgTotal = itens.filter((i) => !/^CON-|^PIN-/.test(i.ref)).reduce((a, i) => a + i.kg, 0)
  const custoMateriais = itens.reduce((a, i) => a + i.total, 0)
  const faltas = itens.filter((i) => i.falta > 0)
  return { tipo, geometria: g, itens, kgTotal, kgAco, custoMateriais, faltas, descricao, stock }
}

// Texto Markdown com a lista e o estado do stock (para os formulários)
function tabelaMateriais(r, euro) {
  const L = []
  L.push('| Ref. | Material | Qtd. | Peso | Em stock | Situação |')
  L.push('|:---|:---|---:|---:|---:|:---|')
  for (const i of r.itens) {
    const sit = i.falta > 0 ? `⚠️ faltam ${fmt(i.falta, i.unidade === 'un' || i.unidade === 'kg' ? 0 : 1)} ${un(i.unidade)} · ${i.reposicaoDias} dias` : '✅'
    L.push(`| ${i.ref} | ${i.designacao} | ${fmt(i.quantidade, i.unidade === 'un' || i.unidade === 'kg' ? 0 : 1)} ${un(i.unidade)} | ${i.kg ? fmt(i.kg) + ' kg' : ''} | ${fmt(i.disponivel)} ${un(i.unidade)} | ${sit} |`)
  }
  L.push(`| | **Total** | | **${fmt(r.kgTotal)} kg** | | ${euro ? `**${euro(r.custoMateriais)}**` : ''} |`)
  return L.join('\n')
}

// Opções para a lista editável do formulário (todo o catálogo)
function catalogoOpcoes() {
  const s = lerStock()
  return s.itens.map((i) => ({ label: `${i.ref} · ${i.designacao} (${un(i.unidade)}, disp. ${fmt(i.disponivel)})`, value: i.ref }))
}

// A partir da lista editada no formulário: mapa de quantidades em texto, peso e custo (preços do catálogo)
function resumoDaLista(listaMateriais, outrosMateriais) {
  const s = lerStock()
  let custo = 0
  let kg = 0
  const linhas = []
  for (const l of listaMateriais || []) {
    const i = s.porRef[l.ref]
    const q = Number(l.quantidade) || 0
    if (!i || q <= 0) continue
    custo += q * i.preco
    kg += q * (i.kgPorUnidade || 0)
    const c = i.unidade === 'un' || i.unidade === 'kg' ? 0 : 1
    linhas.push(`- ${i.ref} | ${i.designacao}: ${fmt(q, c)} ${un(i.unidade)}${l.nota ? ` (${l.nota})` : ''}`)
  }
  // Materiais ou serviços fora do catálogo (preço estimado indicado no formulário)
  for (const o of outrosMateriais || []) {
    const q = Number(o.quantidade) || 0
    if (!o.designacao || q <= 0) continue
    custo += q * (Number(o.precoUnitario) || 0)
    linhas.push(`- (fora do catálogo) | ${o.designacao}: ${fmt(q, Number.isInteger(q) ? 0 : 2)} ${o.unidade || 'un'}${o.nota ? ` (${o.nota})` : ''}`)
  }
  return { mapaQuantidades: linhas.join('\n'), custoMateriais: Math.round(custo * 100) / 100, pesoListaKg: Math.round(kg) }
}

module.exports = { gerarListaMateriais, tabelaMateriais, catalogoOpcoes, resumoDaLista, lerStock, fmt, un }
