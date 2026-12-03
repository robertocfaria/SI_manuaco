// Ficha técnica da solução, mostrada dentro do formulário "Validar a solução técnica" (componente HTML).
// Corre entre "Preparar a solução técnica" e "Validar a solução técnica" e prepara a variável `ficha`
// com os textos já formatados (números à portuguesa, mapa de quantidades agrupado por família, pesos).
// O aspeto (cores, logótipo, tabela) está no próprio formulário: forms/form-validar-solucao.form.

const { lerStock, fmt, un } = require('./materiais')

const TIPOS = {
  'estrutura-metalica': 'Estrutura metálica',
  'cobertura-fachada': 'Cobertura e fachada',
  serralharia: 'Serralharia',
  caldeiraria: 'Caldeiraria',
  outro: 'Outro',
}
const E_ACO = /^(PER|MAD|TUB|CAN|VAR|CHA)-/

const euro = (n) => `${fmt(n, 2)} €`

const dataPT = (d) => {
  if (!d) return '-'
  const m = String(d).match(/^(\d{4})-(\d{2})-(\d{2})/)
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(d)
}

function dadosFicha(v, info) {
  const s = lerStock()
  const grupos = new Map()
  let kgTotal = 0
  let kgAco = 0
  let custoLista = 0
  for (const l of v.listaMateriais || []) {
    const i = s.porRef[l.ref]
    const q = Number(l.quantidade) || 0
    if (!i || q <= 0) continue
    const kg = q * (i.kgPorUnidade || 0)
    const total = q * (i.preco || 0)
    custoLista += total
    kgTotal += kg
    if (E_ACO.test(i.ref)) kgAco += kg
    if (!grupos.has(i.familia)) grupos.set(i.familia, { familia: i.familia, kgNum: 0, totalNum: 0, itens: [] })
    const g = grupos.get(i.familia)
    g.kgNum += kg
    g.totalNum += total
    g.itens.push({
      ref: i.ref,
      designacao: i.designacao,
      nota: l.nota || '',
      qtd: fmt(q, i.unidade === 'un' || i.unidade === 'kg' ? 0 : 1),
      un: un(i.unidade),
      kg: kg ? fmt(kg) : '-',
      preco: `${euro(i.preco || 0)}/${un(i.unidade)}`,
      total: euro(total),
    })
  }
  const outros = (v.outrosMateriais || [])
    .filter((o) => o && o.designacao && Number(o.quantidade) > 0)
    .map((o) => {
      const q = Number(o.quantidade)
      const p = Number(o.precoUnitario) || 0
      return { designacao: o.designacao, nota: o.nota || '', qtd: fmt(q, Number.isInteger(q) ? 0 : 2), un: un(o.unidade || 'un'), preco: p ? `${euro(p)}/${un(o.unidade || 'un')}` : 'a cotar', total: p ? euro(q * p) : '-', totalNum: q * p }
    })
  const custoOutros = outros.reduce((a, o) => a + o.totalNum, 0)
  const listaGrupos = [...grupos.values()].map(({ kgNum, totalNum, ...g }) => ({ ...g, kg: fmt(kgNum), total: euro(totalNum) }))
  // Subempreitadas estimadas na consulta ao SIG (galvanização, transporte, elevação)
  const subs = (v.linhasSubempreitadas || []).map((l) => ({ nome: l.nome, total: euro(Number(l.total) || 0) }))
  const custoSubs = (v.linhasSubempreitadas || []).reduce((a, l) => a + (Number(l.total) || 0), 0)
  const nArtigos = listaGrupos.reduce((a, g) => a + g.itens.length, 0) + outros.length
  const peso = Number(v.pesoEstimadoKg) || 0

  // Prazo da obra: o da engenharia (prazoExecucaoDias) ou, se faltar, o do planeamento do SIG
  const dias = (a, b) => Math.round((new Date(`${b}T12:00:00Z`) - new Date(`${a}T12:00:00Z`)) / 86400000) + 1
  const diasSIG = v.dataInicioPossivel && v.dataConclusaoPrevista ? dias(v.dataInicioPossivel, v.dataConclusaoPrevista) : null
  const prazoDias = Number(v.prazoExecucaoDias) || diasSIG
  // Não se sabe quando a obra começa (depende da adjudicação). O SIG planeia como se fosse adjudicada hoje:
  // a duração "após a adjudicação" é de hoje até à conclusão planeada (inclui preparação, material e carga atual da fábrica).
  const hojeISO = info.data
  const aposAdj = v.dataConclusaoPrevista ? dias(hojeISO, v.dataConclusaoPrevista) : prazoDias
  const semanasAdj = aposAdj ? Math.ceil(aposAdj / 7) : null
  const validade = Number(v.validadePropostaDias) || 30
  const somar = (iso, n) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
  let limiteAdj = null
  let estado = 'av'
  let avaliacao = 'O cliente não indicou prazo: a obra fica concluída cerca de ' + (semanasAdj ? `${semanasAdj} semanas após a adjudicação` : 'no prazo a acordar')
  if (v.prazoPretendido && aposAdj) {
    limiteAdj = somar(v.prazoPretendido, -aposAdj)
    const ultimoDiaValidade = somar(hojeISO, validade)
    if (limiteAdj >= ultimoDiaValidade) { estado = 'ok'; avaliacao = `Cumpre o prazo do cliente: basta a adjudicação chegar até ${dataPT(limiteAdj)}, o que fica para lá da validade da proposta (${validade} dias)` }
    else if (limiteAdj >= hojeISO) { estado = 'av'; avaliacao = `Só cumpre o prazo do cliente se a adjudicação chegar até ${dataPT(limiteAdj)}, antes do fim da validade da proposta (${validade} dias)` }
    else { estado = 'ko'; avaliacao = `Não cumpre o prazo do cliente, mesmo com adjudicação hoje: faltam cerca de ${Math.ceil(dias(limiteAdj, hojeISO) / 7)} semanas` }
  }

  return {
    numero: info.numero,
    data: dataPT(info.data),
    tipo: TIPOS[v.tipoTrabalho] || v.tipoTrabalho || '',
    titulo: v.designacaoObra || 'Obra',
    subtitulo: [v.clienteNome, v.localObra].filter(Boolean).join('  ·  '),
    cliente: v.clienteNome || '-',
    contacto: v.clienteEmail || '-',
    local: v.localObra || '-',
    prazoPretendido: dataPT(v.prazoPretendido),
    pedidoId: v.pedidoId || '-',
    pesoT: peso ? `${fmt(peso / 1000, 1)} t` : '-',
    pesoKg: peso ? `${fmt(peso)} kg` : '',
    prazo: prazoDias ? `${prazoDias} dias` : 'a definir',
    conclusao: semanasAdj ? `conclusão ~${semanasAdj} semanas após adjudicação` : '',
    prazoObra: {
      dias: prazoDias ? `${prazoDias} dias (${fmt(prazoDias / 7, 1)} semanas)` : 'a definir',
      origem: Number(v.prazoExecucaoDias) ? 'execução, indicado pela engenharia' : 'execução, estimado pelo SIG',
      aposAdj: semanasAdj ? `~${semanasAdj} semanas` : '-',
      pretendido: v.prazoPretendido ? dataPT(v.prazoPretendido) : 'não indicado',
      limiteAdj: limiteAdj ? dataPT(limiteAdj) : '-',
      estado,
      avaliacao,
      seccaoCritica: v.seccaoCritica || '-',
    },
    area: v.areaEstimadaM2 ? `${fmt(v.areaEstimadaM2)} m²` : '-',
    artigos: String(nArtigos),
    kgLista: `${fmt(kgTotal / 1000, 1)} t com revestimentos`,
    pedido: v.descricaoPedido || '-',
    solucao: v.descricaoSolucao || '-',
    grupos: listaGrupos,
    temOutros: outros.length > 0,
    outros,
    kgTotal: fmt(kgTotal),
    kgAco: fmt(kgAco),
    // Valores de referência (catálogo e precos.json) para comparar com as cotações dos fornecedores
    custoLista: euro(custoLista),
    custoOutros: euro(custoOutros),
    custoMateriaisRef: euro(custoLista + custoOutros),
    temSubs: subs.length > 0,
    subs,
    custoSubsRef: euro(custoSubs),
    custoTotalRef: euro(custoLista + custoOutros + custoSubs),
  }
}

module.exports = { dadosFicha, dataPT }
