// SIG simulado da Manuaço: capacidade da produção, encomendas em curso e stock de materiais.
//
// Numa implementação real, este módulo chamaria a API do SIG (ERP). Aqui os dados vêm de
// sig-dados.json (podem alterá-lo) e o cálculo é feito assim:
//   1. Gera a lista de materiais da solução tipo a partir das medidas do pedido (materiais.js)
//      e confirma cada material no stock da empresa (stock.json).
//   2. Converte o peso de aço em horas por secção (corte, soldadura, pintura, montagem em obra).
//   3. Se faltar material, o fabrico (ou só a montagem, no caso dos painéis) espera pela reposição.
//   4. Planeia semana a semana com as horas livres de cada secção (capacidade menos as
//      encomendas em curso) e calcula a data de conclusão prevista.
//   5. Compara com o prazo pedido pelo cliente e dá um parecer de viabilidade.

const fs = require('fs')
const path = require('path')

const FICHEIRO_DADOS = path.join(__dirname, 'sig-dados.json')
const { gerarListaMateriais, fmt: fmtM, un: unM } = require('./materiais')

function lerDados() {
  return JSON.parse(fs.readFileSync(FICHEIRO_DADOS, 'utf8'))
}

const num = (s) => Number(String(s).replace(/\s/g, '').replace(',', '.'))
const fmt = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0') // 11 520, 4 800
const un = (u) => (u === 'm2' ? 'm²' : u)
const dataISO = (d) => d.toISOString().slice(0, 10)
const dataPT = (d) => d.toLocaleDateString('pt-PT')

// Segunda-feira da semana atual + n semanas
function inicioSemana(n, hoje = new Date()) {
  const d = new Date(Date.UTC(hoje.getFullYear(), hoje.getMonth(), hoje.getDate()))
  const dia = (d.getUTCDay() + 6) % 7 // 0 = segunda
  d.setUTCDate(d.getUTCDate() - dia + 7 * n)
  return d
}
const fimSemana = (n, hoje) => {
  const d = inicioSemana(n, hoje)
  d.setUTCDate(d.getUTCDate() + 4) // sexta-feira
  return d
}

// 1. Medidas e lista de materiais: ver materiais.js (solução tipo + stock.json)

// 2 a 5. Planeamento
function consultarSIG(v, hoje = new Date()) {
  const dados = lerDados()
  const tipo = dados.racios[v.tipoTrabalho] ? v.tipoTrabalho : 'outro'
  const racio = dados.racios[tipo]
  const texto = [v.descricaoPedido, v.emailTexto, v.historicoRespostas].filter(Boolean).join('\n')
  // Lista de materiais da solução tipo (materiais.js + stock.json): dá o peso e as faltas de stock
  const lista = gerarListaMateriais(v)
  const g = lista.geometria
  const dim = { area: g.area, origem: g.origem.join('; ') }
  const kg = lista.kgAco
  const N = dados.semanasPlaneamento

  // Horas por secção
  const horasObra = {}
  for (const s of dados.seccoes) horasObra[s.id] = Math.round((kg / 1000) * (racio.horasPorTonelada[s.id] || 0))
  const horasTotal = Object.values(horasObra).reduce((a, b) => a + b, 0)

  // Capacidade e carga semana a semana
  const cap = {}
  const carga = {}
  for (const s of dados.seccoes) {
    cap[s.id] = s.operarios * s.horasSemana * s.eficiencia
    carga[s.id] = Array(N).fill(0)
  }
  for (const e of dados.encomendasEmCurso) {
    for (let w = Math.max(0, e.semanaInicio); w < Math.min(N, e.semanaInicio + e.semanas); w++) {
      for (const s of dados.seccoes) carga[s.id][w] += (e.horas[s.id] || 0) / e.semanas
    }
  }
  const livre = (id, w) => Math.max(0, cap[id] - carga[id][w])

  // Ocupação e horas livres nas próximas 8 semanas (sem esta obra)
  const H = Math.min(8, N)
  let capTot = 0, cargaTot = 0
  for (const s of dados.seccoes) for (let w = 0; w < H; w++) { capTot += cap[s.id]; cargaTot += Math.min(cap[s.id], carga[s.id][w]) }
  const ocupacaoAtualPct = Math.round((cargaTot / capTot) * 100)
  const capacidadeDisponivel = Math.round(capTot - cargaTot)

  // Stock (stock.json): o que falta atrasa o início do fabrico; os revestimentos só atrasam a montagem em obra
  let atrasoDias = 0
  let atrasoPainelDias = 0
  for (const i of lista.faltas) {
    if (/^REV-|^FIX-AUTO/.test(i.ref)) atrasoPainelDias = Math.max(atrasoPainelDias, i.reposicaoDias)
    else atrasoDias = Math.max(atrasoDias, i.reposicaoDias)
  }
  const materiais = lista.faltas

  // Planeamento: corte -> soldadura (1 semana depois) -> pintura (1 semana depois) -> montagem em obra (depois da pintura)
  const semanaInicio = 1 + Math.ceil(atrasoDias / 7) // a próxima semana é para preparação e compras
  const plano = {}
  const alocar = (id, desde, naoAntesDe) => {
    let resto = horasObra[id]
    let ini = null
    let w = desde
    for (; w < N && resto > 0; w++) {
      const h = livre(id, w)
      if (h <= 0) continue
      if (ini === null) ini = w
      resto -= h
    }
    if (resto > 0) return null // não cabe no horizonte
    const fim = Math.max(w - 1, naoAntesDe ?? 0)
    return { inicio: ini ?? desde, fim }
  }
  plano.corte = alocar('corte', semanaInicio)
  plano.soldadura = plano.corte && alocar('soldadura', plano.corte.inicio + 1, plano.corte.fim)
  plano.pintura = plano.soldadura && alocar('pintura', plano.soldadura.inicio + 1, plano.soldadura.fim)
  plano.montagem = plano.pintura && alocar('montagem', Math.max(plano.pintura.fim + 1, 1 + Math.ceil(atrasoPainelDias / 7)))

  const cabe = !!plano.montagem
  const dataInicio = inicioSemana(semanaInicio, hoje)
  const dataConclusao = cabe ? fimSemana(plano.montagem.fim, hoje) : null
  const prazo = v.prazoPretendido ? new Date(`${v.prazoPretendido}T00:00:00Z`) : null

  // Secção crítica: a que fica mais carregada durante a obra
  let critica = null
  for (const s of dados.seccoes) {
    const p = plano[s.id]
    if (!p) { critica = critica || s; continue }
    let c = 0, h = 0
    for (let w = p.inicio; w <= p.fim; w++) { c += cap[s.id]; h += Math.min(cap[s.id], carga[s.id][w]) }
    const pct = c ? (h + horasObra[s.id]) / c : 1
    if (!critica || pct > critica.pct) critica = { ...s, pct }
  }

  let viabilidadeSIG
  let folgaDias = null
  if (!cabe) viabilidadeSIG = 'Sem capacidade no horizonte de planeamento'
  else if (!prazo) viabilidadeSIG = 'Viável (o cliente não indicou prazo)'
  else {
    folgaDias = Math.round((prazo - dataConclusao) / 86400000)
    if (folgaDias >= 14) viabilidadeSIG = 'Viável dentro do prazo'
    else if (folgaDias >= 0) viabilidadeSIG = 'Viável, mas com pouca folga'
    else viabilidadeSIG = 'Não cumpre o prazo pedido'
  }

  // Texto para os formulários (Markdown)
  const iconeParecer = !cabe || (folgaDias !== null && folgaDias < 0) ? '🔴' : folgaDias !== null && folgaDias < 14 ? '🟠' : '🟢'
  // A obra só começa depois da adjudicação: o planeamento é dado em semanas após a adjudicação
  // (semana 1 = primeira semana depois de adjudicada) e a data-limite de adjudicação para cumprir o prazo do cliente.
  const semanasRel = (a, b) => (a === b ? `semana ${a}` : `semanas ${a} a ${b}`)
  const semanasAteFim = cabe ? plano.montagem.fim : null
  const limiteAdj = prazo && dataConclusao ? new Date(prazo.getTime() - (dataConclusao - hoje)) : null
  let frase
  if (!cabe) frase = `A produção não tem capacidade para concluir esta obra nas próximas ${N} semanas.`
  else if (!prazo) frase = `Conclusão cerca de **${semanasAteFim} semanas após a adjudicação** (o cliente não indicou prazo).`
  else if (folgaDias >= 0) frase = `Conclusão cerca de **${semanasAteFim} semanas após a adjudicação**. Para cumprir o prazo pedido (${dataPT(prazo)}), a adjudicação tem de chegar até ${dataPT(limiteAdj)}.`
  else frase = `Conclusão cerca de **${semanasAteFim} semanas após a adjudicação**: mesmo adjudicando hoje, não cumpre o prazo pedido (${dataPT(prazo)}), faltam ${Math.ceil(-folgaDias / 7)} semanas.`

  const cargaSeccao = (id) => {
    const p = plano[id]
    if (!p) return null
    let c = 0, h = 0
    for (let w = p.inicio; w <= p.fim; w++) { c += cap[id]; h += Math.min(cap[id], carga[id][w]) }
    return Math.round(((h + horasObra[id]) / c) * 100)
  }
  const semaforo = (pct) => (pct === null ? '🔴' : pct > 95 ? '🔴' : pct >= 80 ? '🟠' : '🟢')

  const L = []
  L.push(`> ${iconeParecer} **${viabilidadeSIG}**  `)
  L.push(`> ${frase}`)
  L.push('')
  L.push('##### Resumo')
  L.push('')
  L.push('| Indicador | Valor |')
  L.push('|:---|:---|')
  L.push(`| Área estimada | ${fmt(dim.area)} m² _(${dim.origem.replace(/ x /g, ' × ').replace(/m2/g, 'm²')})_ |`)
  L.push(`| Aço estimado | ≈ ${fmt(kg / 1000)} t |`)
  L.push(`| Horas de trabalho | ${fmt(horasTotal)} h |`)
  L.push(`| Início do fabrico | semana ${semanaInicio} após a adjudicação${atrasoDias ? ` _(aguarda material: ${atrasoDias} dias)_` : ''} |`)
  L.push(`| Conclusão | ${cabe ? `**cerca de ${semanasAteFim} semanas após a adjudicação**` : '—'} |`)
  if (limiteAdj) L.push(`| Adjudicar até | ${dataPT(limiteAdj)} _(para cumprir o prazo do cliente)_ |`)
  if (prazo) L.push(`| Prazo pedido pelo cliente | ${dataPT(prazo)}${folgaDias !== null ? (folgaDias >= 0 ? ` _(folga de ${folgaDias} dias se adjudicada hoje)_` : ` _(atraso de ${-folgaDias} dias mesmo se adjudicada hoje)_`) : ''} |`)
  L.push(`| Ocupação da fábrica (próximas 8 semanas) | ${ocupacaoAtualPct} % _(${fmt(capacidadeDisponivel)} h livres)_ |`)
  if (critica) L.push(`| Secção crítica | ${critica.nome} |`)
  L.push('')
  L.push('##### Planeamento por secção')
  L.push('')
  L.push('| Secção | Horas | Período | Carga da secção |')
  L.push('|:---|---:|:---|:---|')
  for (const s of dados.seccoes) {
    const p = plano[s.id]
    const pct = cargaSeccao(s.id)
    const quando = p ? `${semanasRel(p.inicio, p.fim)} após a adjudicação` : 'sem capacidade'
    L.push(`| ${s.nome} | ${fmt(horasObra[s.id])} h | ${quando} | ${semaforo(pct)} ${pct === null ? '—' : pct + ' %'} |`)
  }
  L.push('')
  L.push('##### Materiais (stock)')
  L.push('')
  if (!materiais.length) L.push(`✅ Os ${lista.itens.length} materiais da lista estão disponíveis em stock.`)
  else {
    L.push(`${lista.itens.length - materiais.length} de ${lista.itens.length} materiais disponíveis. Em falta:`)
    L.push('')
    L.push('| Material | Necessário | Disponível | Reposição |')
    L.push('|:---|---:|---:|:---|')
    for (const m of materiais) {
      const c = m.unidade === 'un' || m.unidade === 'kg' ? 0 : 1
      L.push(`| ${m.designacao} | ${fmtM(m.quantidade, c)} ${unM(m.unidade)} | ${fmtM(m.disponivel, c)} ${unM(m.unidade)} | ⚠️ ${m.reposicaoDias} dias${/^REV-|^FIX-AUTO/.test(m.ref) ? ' (só para a montagem)' : ''} |`)
    }
  }
  L.push('')
  L.push('_A lista completa de materiais está no passo "Preparar a solução técnica"._')
  L.push('')
  L.push('##### Encomendas em curso na fábrica')
  L.push('')
  for (const e of dados.encomendasEmCurso) {
    const ini = inicioSemana(e.semanaInicio, hoje)
    const fim = fimSemana(e.semanaInicio + e.semanas - 1, hoje)
    L.push(`- **${e.ref}** · ${e.cliente} · ${e.descricao.replace(/m2/g, 'm²')} _(${dataPT(ini)} – ${dataPT(fim)})_`)
  }
  L.push('')
  L.push(`_Consulta ao SIG em ${new Date().toLocaleString('pt-PT')}. Valores simulados (sig-dados.json); num sistema real viriam da API do SIG._`)
  const linhas = L

  // O mesmo resumo em dados estruturados, para o formulário "Estimar as horas" (componente HTML)
  const nivel = (pct) => (pct === null || pct > 95 ? 'ko' : pct >= 80 ? 'av' : 'ok')
  const sig = {
    viabilidade: viabilidadeSIG,
    estado: iconeParecer === '🔴' ? 'ko' : iconeParecer === '🟠' ? 'av' : 'ok',
    frase: frase.replace(/\*\*/g, ''),
    area: `${fmt(dim.area)} m²`,
    aco: `${fmtM(kg / 1000, 1)} t`,
    horasTotal: `${fmt(horasTotal)} h`,
    inicio: `semana ${semanaInicio}`,
    esperaMaterial: atrasoDias ? `aguarda material: ${atrasoDias} dias` : 'material disponível',
    conclusao: cabe ? `~${semanasAteFim} semanas` : '-',
    limiteAdj: limiteAdj ? dataPT(limiteAdj) : '-',
    prazo: prazo ? dataPT(prazo) : 'não indicado',
    folga: !limiteAdj ? 'após a adjudicação' : folgaDias >= 0 ? `adjudicar até ${dataPT(limiteAdj)}` : 'não cumpre o prazo',
    ocupacao: `${ocupacaoAtualPct} %`,
    horasLivres: `${fmt(capacidadeDisponivel)} h livres em 8 semanas`,
    critica: critica ? critica.nome : '-',
    seccoes: dados.seccoes.map((x) => {
      const p = plano[x.id]
      const pct = cargaSeccao(x.id)
      return {
        nome: x.nome,
        horas: `${fmt(horasObra[x.id])} h`,
        periodo: p ? `${semanasRel(p.inicio, p.fim)} (${p.fim - p.inicio + 1} sem.)` : 'sem capacidade',
        carga: pct === null ? '-' : `${pct} %`,
        barra: `b${Math.min(10, Math.round((pct ?? 100) / 10))}`,
        nivel: nivel(pct),
      }
    }),
    stockOk: !materiais.length,
    stockResumo: materiais.length ? `${lista.itens.length - materiais.length} de ${lista.itens.length} materiais disponíveis` : `Os ${lista.itens.length} materiais da lista estão disponíveis em stock`,
    faltas: materiais.map((m) => {
      const c = m.unidade === 'un' || m.unidade === 'kg' ? 0 : 1
      return { designacao: m.designacao, necessario: `${fmtM(m.quantidade, c)} ${unM(m.unidade)}`, disponivel: `${fmtM(m.disponivel, c)} ${unM(m.unidade)}`, reposicao: `${m.reposicaoDias} dias${/^REV-|^FIX-AUTO/.test(m.ref) ? ' (só montagem)' : ''}` }
    }),
    encomendas: dados.encomendasEmCurso.map((e) => ({
      ref: e.ref,
      cliente: e.cliente,
      descricao: e.descricao.replace(/m2/g, 'm²'),
      periodo: `${dataPT(inicioSemana(e.semanaInicio, hoje))} a ${dataPT(fimSemana(e.semanaInicio + e.semanas - 1, hoje))}`,
    })),
    consulta: new Date().toLocaleString('pt-PT'),
  }

  return {
    capacidadeDisponivel,
    ocupacaoAtualPct,
    dataInicioPossivel: dataISO(dataInicio),
    dataConclusaoPrevista: dataConclusao ? dataISO(dataConclusao) : null,
    areaEstimadaM2: Math.round(dim.area),
    pesoEstimadoKg: Math.round(kg),
    horasEstimadasSIG: horasObra,
    seccaoCritica: critica ? critica.nome : null,
    faltaMaterial: materiais.some((m) => m.falta > 0),
    cumprePrazo: prazo && dataConclusao ? dataConclusao <= prazo : null,
    viabilidadeSIG,
    sigResumo: linhas.join('\n'),
    sig,
    // Detalhe interno para a estimativa de custos (não vai para o Camunda)
    _detalhe: {
      kg,
      lista,
      texto,
      materiais,
      horasObra,
      diasMontagem: plano.montagem ? (plano.montagem.fim - plano.montagem.inicio + 1) * 5 : 10,
      prazoExecucaoDias: dataConclusao ? Math.round((dataConclusao - dataInicio) / 86400000) + 1 : null,
    },
    dataConsultaSIG: new Date().toISOString(),
  }
}

module.exports = { consultarSIG }
