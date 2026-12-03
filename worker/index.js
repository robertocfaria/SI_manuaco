// Job workers do PR01.1 Receber o pedido e elaborar o orçamento (TO-BE), Manuaço, SA.
// Grupo 4, SI 2026/2027, LEI.
//
// Trata os tipos de job do modelo:
//   extrair-pedido-ia         -> a IA lê o email e preenche o pedido (ver email-ia.js)
//   consultar-capacidade-sig  -> SIG simulado (capacidade por secção, encomendas em curso, stock; ver sig-simulado.js)
//   calcular-orcamento        -> cálculo dos custos, valorTotal, exigeAprovacao e variável `proposta` (ver proposta.js)
//   gerar-proposta-pdf        -> PDF da proposta, só antes do envio ao cliente
//   enviar-email              -> envio de email simulado (registado em saida/emails.log)
//
// Arranque: npm install && npm start   (configuração no ficheiro .env, ver .env.example)

require('dotenv').config()
const fs = require('fs')
const path = require('path')
const { Camunda8 } = require('@camunda8/sdk')
const { job, PREFIXO_JOB } = require('./jobs')
const { consultarSIG } = require('./sig-simulado')
const { estimarOrcamento, precos } = require('./orcamento-preliminar')
const { resumoDaLista } = require('./materiais')
const { dadosFicha } = require('./ficha-solucao')
const { dadosProposta, gerarPdfProposta } = require('./proposta')
const { evento, juntar } = require('./historico')
const { comprasNecessarias, receberCotacoes, registarCotacoes } = require('./cotacoes-fornecedores')

const PASTA_SAIDA = path.resolve(process.env.PASTA_SAIDA || './saida')
fs.mkdirSync(PASTA_SAIDA, { recursive: true })

const c8 = new Camunda8()
const zeebe = c8.getZeebeGrpcApiClient()

// Receção do email (pasta caixa-entrada/ e, opcionalmente, IMAP) e leitura pela IA
require('./email-ia').registarWorkers(zeebe)

const euro = (v) =>
  new Intl.NumberFormat('pt-PT', { style: 'currency', currency: 'EUR' }).format(v)
const num = (v) => (v === null || v === undefined || v === '' ? 0 : Number(v))
const arred = (v) => Math.round(v * 100) / 100
const hoje = () => new Date().toISOString().slice(0, 10)
const PAGAMENTO = {
  '30-70': '30% na adjudicação, 70% na conclusão',
  '50-50': '50% na adjudicação, 50% na conclusão',
  '30-dias': '100% a 30 dias da fatura',
}

// ---------------------------------------------------------------------------
// 1. Consultar a capacidade disponível no SIG (API simulada)
// ---------------------------------------------------------------------------
zeebe.createWorker({
  taskType: job('consultar-capacidade-sig'),
  taskHandler: async (job) => {
    // SIG simulado: capacidade por secção, encomendas em curso e stock (ver sig-simulado.js e sig-dados.json)
    const { _detalhe, ...resultado } = consultarSIG(job.variables)
    // Estimativa preliminar com a tabela de preços (precos.json): pré-preenche os formulários seguintes
    const estimativa = estimarOrcamento({ ...resultado, _detalhe })
    const { sigResumo, sig, ...curto } = resultado
    console.log(`[SIG] instância ${job.processInstanceKey}:`, curto)
    console.log(`[ESTIMATIVA] instância ${job.processInstanceKey}: ${estimativa.estimativaPreliminar} € (materiais ${estimativa.custoMateriais} €, ${estimativa.horasFabrico} h fabrico, ${estimativa.horasMontagem} h montagem)`)
    return job.complete({ ...resultado, ...estimativa })
  },
})

// ---------------------------------------------------------------------------
// 1b. Preparar a ficha técnica da solução
//     Corre entre "Preparar a solução técnica" e "Validar a solução técnica".
//     Prepara a variável `ficha`, que o formulário de validação mostra como um documento
//     da Manuaço (componente HTML do formulário, com logótipo, indicadores e mapa de quantidades).
// ---------------------------------------------------------------------------
zeebe.createWorker({
  taskType: job('gerar-ficha-solucao'),
  taskHandler: async (job) => {
    const v = job.variables
    const versaoFicha = num(v.versaoFicha) + 1
    const ref = String(v.pedidoId || `PED-${String(job.processInstanceKey).slice(-8)}`)
    const numero = `FT-${ref}-v${versaoFicha}`
    const ficha = dadosFicha(v, { numero, data: hoje() })
    const daLista = resumoDaLista(v.listaMateriais, v.outrosMateriais)
    console.log(`[FICHA] instância ${job.processInstanceKey}: ${numero} (${ficha.artigos} artigos, ${ficha.kgTotal} kg)`)
    return job.complete({
      versaoFicha,
      ficha,
      mapaQuantidades: daLista.mapaQuantidades,
      custoMateriais: daLista.custoMateriais,
      pesoListaKg: daLista.pesoListaKg,
    })
  },
})

// ---------------------------------------------------------------------------
// 2. Calcular os custos e gerar a proposta (PDF)
//    Parâmetros (limite e custos/hora) vêm dos task headers do BPMN.
// ---------------------------------------------------------------------------
zeebe.createWorker({
  taskType: job('calcular-orcamento'),
  taskHandler: async (job) => {
    const v = job.variables
    const h = job.customHeaders || {}
    const limiteAprovacao = num(h.limiteAprovacao || 50000)
    // Custos por hora: tabela de preços (precos.json); o task header só serve de alternativa
    const tabela = precos()
    const custoHoraFabrico = num(tabela.custoHoraFabrico ?? h.custoHoraFabrico ?? 32)
    const custoHoraMontagem = num(tabela.custoHoraMontagem ?? h.custoHoraMontagem ?? 38)

    const custoMaoObra = arred(
      num(v.horasFabrico) * custoHoraFabrico + num(v.horasMontagem) * custoHoraMontagem
    )
    const custoTotal = arred(num(v.custoMateriais) + num(v.custoSubempreitadas) + custoMaoObra)
    const valorTotal = arred(custoTotal * (1 + num(v.margem) / 100))
    const exigeAprovacao = valorTotal > limiteAprovacao

    const versao = num(v.versaoProposta) + 1
    // O número que o cliente vê não leva a versão interna (v1, v2...): as versões só existem dentro da Manuaço
    const numeroCliente = `PROP-${new Date().getFullYear()}-${String(job.processInstanceKey).slice(-6)}`
    const numeroProposta = `${numeroCliente}-v${versao}`
    // Vai à Administração se ultrapassar o limite ou se a Administração pediu para aprovar no fim ("Decidir se avança")
    const administracaoQuerAprovar = v.administracaoQuerAprovar === true
    const motivoAprovacao = exigeAprovacao
      ? `Valor acima do limite de aprovação (${euro(limiteAprovacao)})`
      : administracaoQuerAprovar
        ? 'A Administração pediu para aprovar este orçamento no fim'
        : null

    // O PDF só é gerado depois da revisão, antes do envio ao cliente (worker gerar-proposta-pdf)
    const calc = { data: hoje(), numeroProposta, numeroCliente, custoTotal, valorTotal, custoHoraFabrico, custoHoraMontagem, exigeAprovacao, limiteAprovacao, motivoAprovacao }
    const proposta = dadosProposta(v, calc)

    const resultado = {
      custoMaoObra,
      custoTotal,
      valorTotal,
      limiteAprovacao,
      exigeAprovacao,
      numeroProposta,
      numeroPropostaCliente: numeroCliente,
      versaoProposta: versao,
      motivoAprovacao,
      propostaPdf: null,
      proposta,
      historico: juntar(
        v.historico,
        v.eventoCotacoes,
        evento('Proposta calculada (automático)', `${numeroProposta} · ${proposta.total}`, {
          nivel: motivoAprovacao ? 'av' : '',
          nota: motivoAprovacao ? `${motivoAprovacao}: vai à Administração` : 'Dentro do limite: não precisa de aprovação',
        })
      ),
    }
    const { proposta: _p, historico: _h, ...curto } = resultado
    console.log(`[CALCULO] instância ${job.processInstanceKey}:`, curto)
    return job.complete(resultado)
  },
})

// ---------------------------------------------------------------------------
// 2b. Gerar a proposta em PDF: só depois da revisão do comercial, imediatamente antes do envio ao cliente
// ---------------------------------------------------------------------------
zeebe.createWorker({
  taskType: job('gerar-proposta-pdf'),
  taskHandler: async (job) => {
    const v = job.variables
    if (!v.proposta) return job.fail({ errorMessage: 'Falta a variável proposta (calcular-orcamento)', retries: 0 })
    const propostaPdf = path.join(PASTA_SAIDA, `${v.numeroProposta || v.proposta.numero}.pdf`)
    await gerarPdfProposta(propostaPdf, v.proposta)
    console.log(`[PDF] instância ${job.processInstanceKey}: ${propostaPdf}`)
    return job.complete({ propostaPdf, dataPropostaPdf: new Date().toISOString() })
  },
})

// ---------------------------------------------------------------------------
// 3. Enviar email (simulado). O modelo e o destinatário vêm dos task headers.
// ---------------------------------------------------------------------------
// Converte uma duração ISO 8601 (P5D, PT2M, PT48H) em texto, para o corpo dos emails
function prazoTexto(iso) {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/.exec(String(iso))
  if (!m) return String(iso)
  const partes = []
  const f = (n, s, p) => n && partes.push(`${n} ${Number(n) === 1 ? s : p}`)
  f(m[1], 'dia', 'dias'); f(m[2], 'hora', 'horas'); f(m[3], 'minuto', 'minutos')
  return partes.join(' e ') || String(iso)
}

// Formata uma data ISO (2027-03-30) como 30/03/2027
const dataPT = (iso) => {
  if (!iso) return null
  const d = new Date(String(iso).length === 10 ? `${iso}T12:00:00Z` : iso)
  return isNaN(d) ? String(iso) : d.toLocaleDateString('pt-PT')
}
const saudacao = (v) => {
  const nome = (v.emailNomeRemetente || '').trim()
  return nome ? `Caro(a) ${nome},` : 'Exmo(a). Senhor(a),'
}
const ASSINATURA =
  `Com os melhores cumprimentos,\n\n` +
  `Departamento Comercial\nManuaço, SA\n` +
  `${process.env.SMTP_USER || 'orcamentos@exemplo.invalid'}`
const refPedido = (v) =>
  [
    v.designacaoObra && `Obra: ${v.designacaoObra}`,
    v.localObra && `Local: ${v.localObra}`,
    v.emailData && `Pedido recebido em: ${dataPT(v.emailData)}`,
    v.pedidoId && `Referência: ${v.pedidoId}`,
  ]
    .filter(Boolean)
    .map((l) => `  - ${l}`)
    .join('\n')

// Motivo da recusa dito ao cliente: o texto do comercial, ou um motivo com base no SIG
function motivoRecusa(v) {
  if (v.mensagemRecusaCliente && String(v.mensagemRecusaCliente).trim()) return String(v.mensagemRecusaCliente).trim()
  if (v.cumprePrazo === false && v.dataConclusaoPrevista)
    return (
      `Após analisarmos o pedido e o planeamento da nossa produção, verificámos que não conseguimos garantir a conclusão ` +
      `da obra até ${dataPT(v.prazoPretendido)}, como pretendido. A data mais próxima que conseguiríamos assegurar seria ` +
      `${dataPT(v.dataConclusaoPrevista)}. Se esta data for compatível com o vosso planeamento, teremos todo o gosto em ` +
      `reavaliar o pedido e apresentar proposta.`
    )
  if (v.viabilidadeSIG && /sem capacidade/i.test(v.viabilidadeSIG))
    return (
      `Após analisarmos o pedido, verificámos que a nossa capacidade de produção para as próximas semanas está ` +
      `totalmente comprometida com obras já adjudicadas, pelo que não conseguiríamos dar a este trabalho a resposta ` +
      `que merece.`
    )
  return (
    `Após uma análise cuidada do pedido, concluímos que, neste momento, não estão reunidas as condições para ` +
    `apresentarmos uma proposta que cumpra os padrões de qualidade e de prazo que procuramos garantir aos nossos clientes.`
  )
}

const MODELOS = {
  'dados-em-falta': (v) => ({
    assunto: `Pedido de orçamento ${v.designacaoObra || ''}: dados em falta [${v.pedidoId}]`,
    corpo:
      `${saudacao(v)}\n\n` +
      `Agradecemos o seu pedido de orçamento, que está a ser tratado pela nossa equipa comercial:\n\n` +
      `${refPedido(v)}\n\n` +
      `Para podermos preparar uma proposta rigorosa, precisamos ainda da seguinte informação:\n\n` +
      `${v.dadosEmFalta || '(ver pedido)'}\n\n` +
      `Pode responder diretamente a este email, mantendo o código ${v.pedidoId} no assunto, e juntar plantas, ` +
      `desenhos ou outros documentos em anexo. Agradecemos a sua resposta no prazo de ` +
      `${prazoTexto(v.prazoRespostaCliente || 'P5D')}; sem resposta nesse prazo, o pedido será encerrado, ` +
      `podendo ser reaberto a qualquer momento.\n\n` +
      `${ASSINATURA}`,
  }),
  recusa: (v) => ({
    assunto: `Pedido de orçamento ${v.designacaoObra || ''} [${v.pedidoId || ''}]`,
    corpo:
      `${saudacao(v)}\n\n` +
      `Agradecemos o interesse demonstrado na Manuaço e a confiança depositada na nossa empresa, relativamente ao pedido:\n\n` +
      `${refPedido(v)}\n\n` +
      `${motivoRecusa(v)}\n\n` +
      `Assim, lamentamos não poder, nas condições pedidas, apresentar proposta para esta obra. Esperamos ter oportunidade de colaborar ` +
      `convosco em futuros projetos e ficamos ao dispor para qualquer esclarecimento.\n\n` +
      `${ASSINATURA}`,
  }),
  'pedido-cotacao': (v) => ({
    assunto: `Pedido de cotação: ${v.designacaoObra || ''}`,
    corpo:
      `Bom dia,\n\nSolicitamos a vossa melhor cotação, com prazo de entrega e validade, para os seguintes materiais ` +
      `(quantidades em falta no nosso armazém):\n\n` +
      `${v.mapaQuantidades || ''}\n\n` +
      `Obra: ${v.designacaoObra || ''}${v.localObra ? ` (${v.localObra})` : ''}\n\n` +
      `Com os melhores cumprimentos,\n\nCompras\nManuaço, SA`,
  }),
  'alerta-aprovacao': (v) => ({
    assunto: `ALERTA: orçamento ${v.numeroProposta || ''} aguarda aprovação`,
    corpo:
      `O orçamento ${v.numeroProposta || ''} (${v.clienteNome || ''}, ${v.designacaoObra || ''}), no valor de ` +
      `${euro(num(v.valorTotal))}, aguarda decisão da Administração há mais do que o prazo definido.\n\n` +
      `Por favor, aprovem ou rejeitem a tarefa "Aprovar o orçamento" no Tasklist.`,
  }),
  orcamento: (v) => {
    const linhas = [
      `Valor global: ${euro(num(v.valorTotal))} (IVA não incluído, à taxa legal em vigor)`,
      v.condicoesPagamento && `Condições de pagamento: ${PAGAMENTO[v.condicoesPagamento] || v.condicoesPagamento}`,
      v.proposta && v.proposta.conclusao && `Prazo de execução: ${v.proposta.prazo}; conclusão ${v.proposta.conclusao}`,
      `Validade da proposta: ${v.validadePropostaDias || 30} dias`,
    ].filter(Boolean)
    return {
      assunto: `Proposta ${v.numeroPropostaCliente || v.numeroProposta || ''}: ${v.designacaoObra || ''} [${v.pedidoId || ''}]`,
      corpo:
        `${saudacao(v)}\n\n` +
        `Agradecemos o seu pedido de orçamento. Junto enviamos a nossa proposta ${v.numeroPropostaCliente || v.numeroProposta || ''} para a obra abaixo.\n\n` +
        `${refPedido(v)}\n\n` +
        `Resumo da proposta:\n${linhas.map((l) => `  - ${l}`).join('\n')}\n\n` +
        (v.observacoesProposta ? `Observações: ${v.observacoesProposta}\n\n` : '') +
        `O detalhe do âmbito, das exclusões e das condições gerais consta do documento em anexo. Para adjudicar, ` +
        `basta responder a este email; ficamos também ao dispor para reunir e esclarecer qualquer ponto da proposta.\n\n` +
        `${ASSINATURA}`,
      anexo: v.propostaPdf,
      anexoNome: v.numeroPropostaCliente ? `Proposta ${v.numeroPropostaCliente} - Manuaço.pdf` : undefined,
    }
  },
}

// Versão HTML simples do corpo (o texto continua a ir como alternativa)
function corpoHtml(texto) {
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const blocos = texto.split(/\n{2,}/).map((b) => {
    const ls = b.split('\n')
    if (ls.every((l) => /^\s*-\s/.test(l))) return `<ul>${ls.map((l) => `<li>${esc(l.replace(/^\s*-\s/, ''))}</li>`).join('')}</ul>`
    if (ls.length > 1 && ls.slice(1).every((l) => /^\s*-\s/.test(l)))
      return `<p>${esc(ls[0])}</p><ul>${ls.slice(1).map((l) => `<li>${esc(l.replace(/^\s*-\s/, ''))}</li>`).join('')}</ul>`
    return `<p>${ls.map(esc).join('<br>')}</p>`
  })
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#222;line-height:1.5;max-width:640px">${blocos.join('')}</div>`
}

const DESTINATARIOS = {
  cliente: (v) => v.clienteEmail || 'cliente@desconhecido',
  // Caso de estudo: nada é enviado para domínios reais da empresa. Por omissão, os emails internos vão para a
  // caixa do processo (SMTP_USER); só são enviados a sério se o destinatário estiver em EMAIL_REAL_PARA.
  fornecedores: () => process.env.EMAIL_FORNECEDORES || process.env.SMTP_USER || 'fornecedores@exemplo.invalid',
  administracao: () => process.env.EMAIL_ADMINISTRACAO || process.env.SMTP_USER || 'administracao@exemplo.invalid',
}

// Envio real por SMTP (opcional). Sem SMTP_HOST, os emails só ficam em saida/emails.log.
// Por omissão só os emails para o cliente saem de verdade (os outros destinatários são fictícios).
let smtp = null
if (process.env.SMTP_HOST) {
  const nodemailer = require('nodemailer')
  smtp = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 465),
    secure: process.env.SMTP_TLS !== 'false',
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  })
}
const ENVIO_REAL = (process.env.EMAIL_REAL_PARA || 'cliente').split(',').map((x) => x.trim())

// ---------------------------------------------------------------------------
// Receber e comparar as cotações (automático)
//   As respostas dos fornecedores vêm da base de dados de cotações (cotacoes.json: último preço de cada
//   fornecedor para cada artigo e serviço). Escolhe a melhor de cada família e serviço, junta o material
//   em stock e guarda o histórico em saida/cotacoes-recebidas.json.
//   Se houver artigos ou serviços sem nenhum fornecedor na base de dados, cotacoesCompletas = false e o
//   processo segue para a tarefa manual "Obter as cotações em falta".
// ---------------------------------------------------------------------------
zeebe.createWorker({
  taskType: job('receber-cotacoes'),
  taskHandler: async (job) => {
    const v = job.variables
    const { _escolhidos, ...r } = receberCotacoes(v)
    const agora = new Date().toISOString()
    for (const e of _escolhidos) {
      fs.appendFileSync(
        path.join(PASTA_SAIDA, 'emails.log'),
        `==== ${agora} | instância ${job.processInstanceKey} | COTAÇÃO RECEBIDA (base de dados)\nDe: ${e.fornecedor} <${e.email || '-'}>\n` +
          `Assunto: Re: Pedido de cotação: ${v.designacaoObra || ''}\n\nCotação para ${e.titulo}: ${e.valor.toFixed(2).replace('.', ',')} € (sem IVA).\n\n`
      )
    }
    const ficheiro = registarCotacoes(PASTA_SAIDA, {
      data: agora,
      instancia: String(job.processInstanceKey),
      pedidoId: v.pedidoId || null,
      obra: v.designacaoObra || null,
      escolhidas: _escolhidos,
      emFalta: r.cotacoes.emFalta,
      custoMateriais: r.custoMateriais,
      custoSubempreitadas: r.custoSubempreitadas,
    })
    console.log(`[COTAÇÕES] instância ${job.processInstanceKey}: ${r.cotacoes.recebidas} propostas; materiais ${r.cotacoes.custoMateriaisTotal} (stock ${r.cotacoes.custoStock}), subempreitadas ${r.cotacoes.totalSubs}` +
      (r.cotacoesCompletas ? '' : `; EM FALTA: ${r.cotacoes.emFalta.map((e) => e.designacao).join(', ')}`) + ` (histórico: ${ficheiro})`)
    // Evento do histórico: fica à parte (este ramo corre em paralelo com a estimativa de horas)
    // e é juntado ao histórico pelo worker calcular-orcamento
    const eventoCotacoes = evento('Cotações recebidas (automático)', `materiais e subempreitadas ${r.cotacoes.custoGlobal}`, {
      nivel: r.cotacoesCompletas ? 'ok' : 'av',
      nota: `${r.cotacoes.recebidas} propostas da base de dados de cotações` + (r.cotacoesCompletas ? '' : `; sem fornecedor: ${r.cotacoes.emFalta.map((e) => e.designacao).join(', ')}`),
      data: agora,
    })
    return job.complete({ ...r, dataCotacoes: agora, eventoCotacoes })
  },
})

zeebe.createWorker({
  taskType: job('enviar-email'),
  taskHandler: async (job) => {
    let v = job.variables
    const h = job.customHeaders || {}
    // Pedido de cotação: o mapa de quantidades e o custo de materiais saem da lista editada em "Preparar a solução"
    let daLista = null
    if (h.modelo === 'pedido-cotacao' && ((v.listaMateriais || []).length || (v.outrosMateriais || []).length)) {
      daLista = resumoDaLista(v.listaMateriais, v.outrosMateriais)
      // Só se pede aos fornecedores o que falta em armazém (stock.json: stock - reservado)
      const compras = comprasNecessarias(v)
      v = { ...v, mapaQuantidades: compras.mapaCompras, linhasSubempreitadas: v.linhasSubempreitadas || [] }
      daLista = { ...daLista, mapaCompras: compras.mapaCompras }
    }
    const modelo = MODELOS[h.modelo]
    if (!modelo) {
      return job.fail({ errorMessage: `Modelo de email desconhecido: ${h.modelo}`, retries: 0 })
    }
    const para = (DESTINATARIOS[h.destinatario] || (() => h.destinatario))(v)
    const email = { modelo: h.modelo, para, data: new Date().toISOString(), ...modelo(v) }

    fs.appendFileSync(
      path.join(PASTA_SAIDA, 'emails.log'),
      `==== ${email.data} | instância ${job.processInstanceKey}\nPara: ${email.para}\nAssunto: ${email.assunto}\n${email.anexo ? 'Anexo: ' + email.anexo + '\n' : ''}\n${email.corpo}\n\n`
    )
    let real = false
    let erroEnvio = null
    if (smtp && ENVIO_REAL.includes(h.destinatario)) {
      try {
        await smtp.sendMail({
          from: process.env.SMTP_FROM || process.env.SMTP_USER,
          to: email.para,
          subject: email.assunto,
          text: email.corpo,
          html: corpoHtml(email.corpo),
          // Responde na mesma conversa do email original do cliente
          ...(h.destinatario === 'cliente' && v.emailMessageId ? { inReplyTo: v.emailMessageId, references: [v.emailMessageId] } : {}),
          attachments: email.anexo && fs.existsSync(email.anexo) ? [{ path: email.anexo, ...(email.anexoNome ? { filename: email.anexoNome } : {}) }] : [],
        })
        real = true
      } catch (e) {
        // Um endereço inválido não deve parar o processo: fica registado e o email conta como simulado
        erroEnvio = e.message
        console.error(`[EMAIL] falha no envio SMTP para ${email.para}: ${e.message}`)
      }
    }
    console.log(`[EMAIL${real ? ' ENVIADO' : ' simulado'}] ${email.modelo} -> ${email.para}: ${email.assunto}`)

    // Rasto no processo (M9 / P7): datas de envio para os indicadores
    const saida = { ultimoEmail: { modelo: email.modelo, para: email.para, data: email.data, enviadoReal: real, erroEnvio } }
    // Histórico: só os emails fora de ramos paralelos (os pedidos de cotação e o alerta correm em paralelo)
    const EVENTOS_EMAIL = { 'dados-em-falta': 'Pedidos os dados em falta ao cliente', recusa: 'Recusa comunicada ao cliente', orcamento: 'Proposta enviada ao cliente' }
    if (EVENTOS_EMAIL[h.modelo]) {
      saida.historico = juntar(v.historico, evento(EVENTOS_EMAIL[h.modelo], `email para ${email.para}${real ? '' : ' (simulado)'}`, { nivel: h.modelo === 'recusa' ? 'ko' : h.modelo === 'orcamento' ? 'ok' : 'av', nota: email.assunto, data: email.data }))
    }
    if (h.modelo === 'orcamento') saida.dataEnvioOrcamento = email.data
    if (h.modelo === 'recusa') saida.dataEnvioRecusa = email.data
    if (h.modelo === 'dados-em-falta') saida.dataPedidoDados = email.data
    if (daLista) Object.assign(saida, daLista)
    return job.complete(saida)
  },
})

console.log(`Workers ativos com o prefixo ${PREFIXO_JOB} (extrair-pedido-ia, consultar-capacidade-sig, gerar-ficha-solucao, calcular-orcamento, gerar-proposta-pdf, receber-cotacoes, enviar-email). Saída: ${PASTA_SAIDA}`)
