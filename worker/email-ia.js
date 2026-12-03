// Entrada do processo: receção do email com o pedido e leitura pela IA.
//
// 1. Caixa de entrada: lê emails (.eml ou .txt) da pasta caixa-entrada/ e, se
//    IMAP_HOST estiver definido no .env, também os emails não lidos de uma caixa IMAP.
//    Cada email publica a mensagem "pedido-orcamento-email", que inicia uma instância.
// 2. Job "extrair-pedido-ia": a IA (Claude) lê o email e devolve os campos do
//    formulário normalizado. Sem ANTHROPIC_API_KEY, usa um extrator simples por regras,
//    para a demonstração funcionar em qualquer PC.

const fs = require('fs')
const { evento, juntar } = require('./historico')
const { job } = require('./jobs')
const path = require('path')
const { simpleParser } = require('mailparser')

const PASTA_ENTRADA = path.resolve(process.env.PASTA_ENTRADA || './caixa-entrada')
const PASTA_PROCESSADOS = path.join(PASTA_ENTRADA, 'processados')
const MENSAGEM = 'pedido-orcamento-email'
const MENSAGEM_RESPOSTA = 'resposta-cliente-email'

const TIPOS = ['estrutura-metalica', 'serralharia', 'cobertura-fachada', 'caldeiraria', 'outro']

// Os anexos ficam no disco (o Camunda só guarda o nome, o tipo e o caminho de cada um)
const PASTA_ANEXOS = path.resolve(process.env.PASTA_SAIDA || './saida', 'anexos')
const IA_TIPOS_IMAGEM = ['image/jpeg', 'image/png', 'image/gif', 'image/webp']
const IA_MAX_BYTES = 15 * 1024 * 1024 // total de anexos enviados à IA por leitura

function guardarAnexos(mail, origem) {
  // Ignora imagens pequenas dentro do corpo (logótipos de assinatura)
  const lista = (mail.attachments || []).filter(
    (a) => a.content && !(a.contentDisposition === 'inline' && (a.contentType || '').startsWith('image/') && a.content.length < 30 * 1024)
  )
  if (!lista.length) return []
  const id = String(mail.messageId || `${origem}-${Date.now()}`).replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80)
  const pasta = path.join(PASTA_ANEXOS, id)
  fs.mkdirSync(pasta, { recursive: true })
  return lista.map((a, i) => {
    const nome = (a.filename || `anexo-${i + 1}`).replace(/[\\/:*?"<>|]+/g, '_')
    const caminho = path.join(pasta, nome)
    fs.writeFileSync(caminho, a.content)
    return { nome, tipo: a.contentType || 'application/octet-stream', tamanho: a.size || a.content.length, caminho }
  })
}

// Pequeno servidor só de leitura para abrir os anexos a partir do formulário do Tasklist.
// Só funciona no PC onde o worker está a correr (http://localhost).
const PORTA_ANEXOS = Number(process.env.PORTA_ANEXOS || 3030)
const TIPOS_FICHEIRO = { '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.txt': 'text/plain; charset=utf-8', '.csv': 'text/csv; charset=utf-8' }
function urlAnexo(a) {
  if (a.url) return a.url
  if (!a.caminho) return null
  const rel = path.relative(PASTA_ANEXOS, a.caminho)
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null
  return `http://localhost:${PORTA_ANEXOS}/anexos/${rel.split(path.sep).map((x) => encodeURIComponent(x).replace(/\(/g, '%28').replace(/\)/g, '%29')).join('/')}`
}
// Opcional: publica os anexos num site por FTP (ex.: alojamento cPanel), para os links abrirem em qualquer PC.
// Precisa no .env: FTP_HOST, FTP_USER, FTP_PASS, ANEXOS_URL_BASE (e opcionalmente FTP_PORT, FTP_PASTA, FTP_SEGURO).
// Cada email fica numa pasta com nome aleatório, para os links não se adivinharem.
async function publicarAnexos(anexos) {
  if (!anexos.length || !process.env.FTP_HOST || !process.env.ANEXOS_URL_BASE) return anexos
  const ftp = require('basic-ftp')
  const cliente = new ftp.Client(30000)
  const pastaRaiz = (process.env.FTP_PASTA || '/').replace(/\/+$/, '') || ''
  const id = require('crypto').randomBytes(12).toString('hex')
  const base = process.env.ANEXOS_URL_BASE.replace(/\/+$/, '')
  try {
    await cliente.access({
      host: process.env.FTP_HOST,
      port: Number(process.env.FTP_PORT || 21),
      user: process.env.FTP_USER,
      password: process.env.FTP_PASS,
      secure: process.env.FTP_SEGURO === 'nao' ? false : true,
      secureOptions: { rejectUnauthorized: false },
    })
    await cliente.ensureDir(`${pastaRaiz}/${id}`)
    for (const a of anexos) {
      await cliente.uploadFrom(a.caminho, a.nome)
      a.url = `${base}/${id}/${encodeURIComponent(a.nome).replace(/\(/g, '%28').replace(/\)/g, '%29')}`
    }
    console.log(`[ANEXOS] ${anexos.length} anexo(s) publicados em ${base}/${id}/`)
  } catch (e) {
    console.error('[ANEXOS] falha no envio por FTP (ficam só no PC):', e.message)
  } finally {
    cliente.close()
  }
  return anexos
}

function servirAnexos() {
  const http = require('http')
  const servidor = http.createServer((req, res) => {
    try {
      const url = decodeURIComponent((req.url || '').split('?')[0])
      if (!url.startsWith('/anexos/')) { res.writeHead(404); return res.end('Não encontrado') }
      const ficheiro = path.resolve(PASTA_ANEXOS, '.' + url.slice('/anexos'.length))
      if (!ficheiro.startsWith(PASTA_ANEXOS + path.sep) || !fs.existsSync(ficheiro) || !fs.statSync(ficheiro).isFile()) {
        res.writeHead(404); return res.end('Anexo não encontrado neste PC')
      }
      const tipo = TIPOS_FICHEIRO[path.extname(ficheiro).toLowerCase()] || 'application/octet-stream'
      res.writeHead(200, { 'Content-Type': tipo, 'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(path.basename(ficheiro))}` })
      fs.createReadStream(ficheiro).pipe(res)
    } catch (e) {
      res.writeHead(400); res.end('Pedido inválido')
    }
  })
  servidor.on('error', (e) => console.error(`[ANEXOS] não foi possível abrir a porta ${PORTA_ANEXOS}: ${e.message}`))
  servidor.listen(PORTA_ANEXOS, '127.0.0.1', () => console.log(`[ANEXOS] anexos disponíveis em http://localhost:${PORTA_ANEXOS}/anexos/`))
}

function textoAnexos(anexos) {
  if (!anexos || !anexos.length) return null
  return anexos
    .map((a) => {
      const info = `(${a.tipo}, ${Math.max(1, Math.round(a.tamanho / 1024))} KB)`
      const url = urlAnexo(a)
      return url ? `- [${a.nome.replace(/[\[\]]/g, '')}](${url}) ${info}` : `- ${a.nome} ${info}`
    })
    .join('\n')
}

// ---------------------------------------------------------------------------
// Caixa de entrada
// ---------------------------------------------------------------------------
// Tira o texto citado de uma resposta (linhas com ">" e o email original abaixo de "... escreveu:")
function semCitacao(texto) {
  const linhas = (texto || '').replace(/\r/g, '').split('\n')
  const fim = (l, seguinte) => {
    const t = l.trim()
    if (/^-{2,}\s*(original message|mensagem original|forwarded|mensagem reencaminhada)/i.test(t)) return true
    if (/^_{5,}$/.test(t)) return true // separador do Outlook
    // "Em qua., 2 de dez. de 2026 às 16:40, Fulano <x@y> escreveu:" (pode vir partido em duas linhas)
    if (/\b(escreveu|wrote)\b/i.test(t) && (/@|^(em|on|no dia)\b/i.test(t) || /:\s*$/.test(t))) return true
    if (/<[^>\s]+@[^>\s]+>/.test(t) && /\b(escreveu|wrote)\b/i.test(seguinte || '')) return true
    if (/^(em|on)\b.{5,80}$/i.test(t) && /\b(escreveu|wrote)\b/i.test(seguinte || '')) return true
    if (/^(de|from)\s*:/i.test(t)) return true
    return false
  }
  const out = []
  for (let i = 0; i < linhas.length; i++) {
    const l = linhas[i]
    if (out.some((x) => x.trim()) && fim(l, linhas[i + 1])) break
    if (l.trim().startsWith('>')) continue
    if (/^--\s*$/.test(l)) break // assinatura
    out.push(l)
  }
  return out.join('\n').trim()
}

// Tira saudação, despedida e assinatura de um email, para ficar só o pedido
function corpoUtil(texto) {
  const linhas = semCitacao(texto).split('\n').map((l) => l.trim())
  const out = []
  for (const l of linhas) {
    if (!l) continue
    if (/^(com os melhores |melhores |os meus |atenciosamente|cumprimentos|obrigad|grat[oa]|sem outro assunto|aguardo|aguardamos|best regards|regards)/i.test(l)) break
    if (/^(bom dia|boa tarde|boa noite|ol[áa]|caros?|cara|exm[oa]s?\.?|prezad[oa]s?)\b[^.]{0,40}[,!:]?$/i.test(l)) continue
    if (/^(enviado do meu|sent from my)/i.test(l)) break
    out.push(l)
  }
  const r = out.join(' ').replace(/\s+/g, ' ').trim()
  return r.charAt(0).toUpperCase() + r.slice(1)
}

async function publicarEmail(zeebe, mail, origem) {
  const de = mail.from?.value?.[0] || {}
  // Resposta a um pedido de dados: o assunto traz o código [PED-...]
  const tag = (mail.subject || '').match(/\[(PED-[A-Za-z0-9]+)\]/)
  if (tag) {
    const messageId = mail.messageId || `${origem}-${Date.now()}`
    await zeebe.publishMessage({
      name: MENSAGEM_RESPOSTA,
      correlationKey: tag[1],
      messageId,
      variables: {
        respostaClienteTexto: semCitacao(mail.text).slice(0, 20000),
        respostaClienteData: (mail.date || new Date()).toISOString(),
        respostaAnexos: await publicarAnexos(guardarAnexos(mail, origem)),
      },
      timeToLive: 'PT1H',
    })
    console.log(`[CAIXA] ${origem}: resposta do cliente ao pedido ${tag[1]} -> ligada à instância à espera`)
    return
  }
  const variables = {
    emailDe: de.name ? `${de.name} <${de.address}>` : de.address || '',
    emailRemetente: de.address || '',
    emailNomeRemetente: de.name || '',
    emailAssunto: mail.subject || '',
    emailMessageId: mail.messageId || null, // para as respostas ficarem na mesma conversa do cliente
    emailData: (mail.date || new Date()).toISOString(),
    emailTexto: (mail.text || '').trim().slice(0, 20000),
  }
  variables.anexos = await publicarAnexos(guardarAnexos(mail, origem))
  variables.anexosTexto = textoAnexos(variables.anexos)
  // Só para demonstração: encurta os prazos de 5 dias e 48 h (ex.: PRAZOS_TESTE=PT1M)
  if (process.env.PRAZOS_TESTE) {
    variables.prazoRespostaCliente = process.env.PRAZOS_TESTE
    variables.prazoAprovacao = process.env.PRAZOS_TESTE
  }
  const messageId = mail.messageId || `${origem}-${Date.now()}`
  await zeebe.publishMessage({
    name: MENSAGEM,
    correlationKey: messageId,
    messageId, // evita instâncias duplicadas para o mesmo email
    variables,
    timeToLive: 0,
  })
  console.log(`[CAIXA] ${origem}: "${variables.emailAssunto}" de ${variables.emailDe} -> nova instância${variables.anexos.length ? ` (${variables.anexos.length} anexo(s))` : ''}`)
}

function vigiarPasta(zeebe) {
  fs.mkdirSync(PASTA_PROCESSADOS, { recursive: true })
  const ler = async () => {
    for (const f of fs.readdirSync(PASTA_ENTRADA)) {
      if (!/\.(eml|txt)$/i.test(f)) continue
      const p = path.join(PASTA_ENTRADA, f)
      try {
        const mail = await simpleParser(fs.readFileSync(p))
        await publicarEmail(zeebe, mail, f)
        fs.renameSync(p, path.join(PASTA_PROCESSADOS, `${Date.now()}-${f}`))
      } catch (e) {
        console.error(`[CAIXA] erro com ${f}:`, e.message)
      }
    }
  }
  setInterval(ler, 5000)
  ler()
  console.log(`[CAIXA] A vigiar a pasta ${PASTA_ENTRADA}`)
}

async function vigiarImap(zeebe) {
  if (!process.env.IMAP_HOST) return
  const { ImapFlow } = require('imapflow')
  const ler = async () => {
    const client = new ImapFlow({
      host: process.env.IMAP_HOST,
      port: Number(process.env.IMAP_PORT || 993),
      secure: process.env.IMAP_TLS !== 'false',
      auth: { user: process.env.IMAP_USER, pass: process.env.IMAP_PASS },
      logger: false,
    })
    try {
      await client.connect()
      const lock = await client.getMailboxLock(process.env.IMAP_PASTA || 'INBOX')
      try {
        const uids = await client.search({ seen: false }, { uid: true })
        for (const uid of uids || []) {
          const msg = await client.fetchOne(uid, { source: true }, { uid: true })
          const mail = await simpleParser(msg.source)
          await publicarEmail(zeebe, mail, `IMAP uid ${uid}`)
          await client.messageFlagsAdd(uid, ['\\Seen'], { uid: true })
        }
      } finally {
        lock.release()
      }
      await client.logout()
    } catch (e) {
      const det = [e.responseText, e.serverResponseCode, e.code].filter(Boolean).join(' | ')
      if (e.authenticationFailed) {
        console.error(`[IMAP] erro: autenticação recusada para ${process.env.IMAP_USER} (verifique IMAP_USER e IMAP_PASS no .env)${det ? ' | ' + det : ''}`)
      } else {
        console.error('[IMAP] erro:', e.message, det ? '| ' + det : '')
      }
      try { client.close() } catch (_) {}
    }
  }
  setInterval(ler, Number(process.env.IMAP_INTERVALO_S || 60) * 1000)
  ler()
  console.log(`[IMAP] A vigiar ${process.env.IMAP_USER}@${process.env.IMAP_HOST}`)
}

// ---------------------------------------------------------------------------
// Extração com IA (Claude) e alternativa por regras
// ---------------------------------------------------------------------------
const INSTRUCOES = `És o assistente do departamento comercial da Manuaço, SA, uma empresa de construções metálicas.
Recebes o email de um cliente com um pedido de orçamento, seguido das respostas do cliente aos nossos pedidos de dados em falta (se houver), e preenches o formulário normalizado do pedido com toda essa informação.
Regras:
- Usa só o que está no email. Não inventes dados: se um campo não estiver no email, devolve string vazia (ou null no prazo).
- clienteNome: empresa ou entidade adjudicante; se não houver, o nome da pessoa.
- clienteEmail: o email de resposta do cliente (normalmente o remetente).
- designacaoObra: nome curto da obra (até 10 palavras).
- tipoTrabalho: um de estrutura-metalica, serralharia, cobertura-fachada, caldeiraria, outro.
- prazoPretendido: data no formato AAAA-MM-DD se o cliente indicar um prazo; caso contrário null.
- descricaoPedido: resumo objetivo do que o cliente pede, com medidas e quantidades se existirem.
- dadosCompletos: true só se houver o suficiente para orçamentar (o que fazer, dimensões ou quantidades, local).
- dadosEmFalta: lista, em português, do que falta pedir ao cliente (vazio se dadosCompletos for true).
- Se houver "Informação pedida ao cliente pelo comercial", dadosCompletos só é true se a resposta do cliente a seguir trouxer essa informação; caso contrário, põe em dadosEmFalta o que continua por responder.
- Os anexos (PDF, imagens, texto) fazem parte do pedido: usa as medidas, quantidades e o local que lá estiverem. Plantas, desenhos ou projeto em anexo contam como entregues.
- Anexos que não consegues abrir (ex.: DWG, Excel) aparecem só pelo nome: refere-os nas observações para o comercial os abrir.
- iaObservacoes: uma ou duas frases para o comercial (dúvidas, ambiguidades, o que leste nos anexos).`

let anthropic = null
let esquema = null
function prepararClaude() {
  if (anthropic) return
  const chave = (process.env.ANTHROPIC_API_KEY || '').trim().replace(/^['"]|['"]$/g, '')
  if (!chave) return
  if (!chave.startsWith('sk-ant-')) {
    console.error('[IA] ANTHROPIC_API_KEY no .env não é uma chave válida (tem de começar por sk-ant-). A usar só as regras.')
    return
  }
  const Anthropic = require('@anthropic-ai/sdk').default
  const { z } = require('zod')
  anthropic = { client: new Anthropic({ apiKey: chave }), z }
  esquema = z.object({
    clienteNome: z.string(),
    clienteEmail: z.string(),
    designacaoObra: z.string(),
    localObra: z.string(),
    tipoTrabalho: z.enum(TIPOS),
    prazoPretendido: z.string().nullable(),
    descricaoPedido: z.string(),
    dadosCompletos: z.boolean(),
    dadosEmFalta: z.string(),
    iaObservacoes: z.string(),
  })
}

// Texto do email + anexos: PDF e imagens vão para a IA como documentos; ficheiros de texto vão como texto;
// os restantes (DWG, Excel, ...) só pelo nome.
function conteudoParaIA(v) {
  const blocos = []
  const outros = []
  let total = 0
  for (const a of v.anexos || []) {
    let dados
    try { dados = fs.readFileSync(a.caminho) } catch { outros.push(`${a.nome} (ficheiro não encontrado)`); continue }
    if (total + dados.length > IA_MAX_BYTES) { outros.push(`${a.nome} (não lido: anexos demasiado grandes)`); continue }
    if (a.tipo === 'application/pdf') {
      blocos.push({ type: 'text', text: `Anexo: ${a.nome}` })
      blocos.push({ type: 'document', title: a.nome, source: { type: 'base64', media_type: 'application/pdf', data: dados.toString('base64') } })
      total += dados.length
    } else if (IA_TIPOS_IMAGEM.includes(a.tipo)) {
      blocos.push({ type: 'text', text: `Anexo: ${a.nome}` })
      blocos.push({ type: 'image', source: { type: 'base64', media_type: a.tipo, data: dados.toString('base64') } })
      total += dados.length
    } else if (a.tipo.startsWith('text/') || /\.(txt|csv)$/i.test(a.nome)) {
      blocos.push({ type: 'text', text: `Anexo ${a.nome}:\n${dados.toString('utf8').slice(0, 20000)}` })
      total += dados.length
    } else {
      outros.push(`${a.nome} (${a.tipo})`)
    }
  }
  const lista = outros.length ? `\n\nAnexos que não foram abertos: ${outros.join('; ')}` : ''
  return [
    { type: 'text', text: `De: ${v.emailDe}\nData: ${v.emailData}\nAssunto: ${v.emailAssunto}\n\n${v.emailTexto}${lista}` },
    ...blocos,
  ]
}

async function extrairComClaude(v) {
  const { zodOutputFormat } = require('@anthropic-ai/sdk/helpers/zod')
  const resp = await anthropic.client.messages.parse({
    model: process.env.ANTHROPIC_MODEL || 'claude-opus-5-5',
    max_tokens: 4000,
    system: INSTRUCOES,
    output_config: { effort: 'low', format: zodOutputFormat(esquema) },
    messages: [{ role: 'user', content: conteudoParaIA(v) }],
  })
  if (resp.stop_reason === 'refusal' || !resp.parsed_output) {
    throw new Error(`resposta da IA sem dados (stop_reason=${resp.stop_reason})`)
  }
  return resp.parsed_output
}

// Extrator simples: serve para a demonstração sem chave de API.
function extrairPorRegras(v) {
  const t = `${v.emailAssunto}\n${v.emailTexto}`
  const lower = t.toLowerCase()
  const procura = (re) => (t.match(re) || [])[1]?.trim() || ''

  // Empresa: linha da assinatura que termina em Lda / S.A. / Unipessoal
  const linhaEmpresa = v.emailTexto
    .split('\n')
    .map((l) => l.trim())
    .reverse()
    .find((l) => /(,?\s(Lda|S\.?A|Unipessoal)\.?)$/i.test(l) && l.length < 80)
  const empresa = linhaEmpresa || ''
  const local =
    procura(/local(?:\s+da\s+obra)?\s*[:-]\s*([^\n.,;]+)/i) ||
    procura(/\b(?:em|no|na)\s+([A-ZÀ-Ú][a-zà-ú]+(?:\s(?:de|do|da)\s[A-ZÀ-Ú][a-zà-ú]+)?)/)
  let tipo = 'outro'
  if (/estrutura|pavilh|pórtico|portico|nave/.test(lower)) tipo = 'estrutura-metalica'
  else if (/cobertura|fachada|painel sandwich|painéis/.test(lower)) tipo = 'cobertura-fachada'
  else if (/guarda|corrim|port[ãa]o|escada|serralh/.test(lower)) tipo = 'serralharia'
  else if (/dep[óo]sito|silo|tanque|caldeir/.test(lower)) tipo = 'caldeiraria'

  let prazo = null
  const d = t.match(/(\d{1,2})[/-](\d{1,2})[/-](\d{4})/)
  if (d) prazo = `${d[3]}-${d[2].padStart(2, '0')}-${d[1].padStart(2, '0')}`

  const temMedidas = /\d+\s*(m2|m²|m\b|metros|t\b|kg|ton)/i.test(t)
  const falta = []
  if (!temMedidas) falta.push('dimensões ou quantidades')
  if (!local) falta.push('local da obra')
  const temDesenhos = (v.anexos || []).some((a) => /pdf|image|dwg|dxf/i.test(a.tipo + a.nome))
  if (!temDesenhos && !/planta|desenho|projeto|anexo/i.test(t)) falta.push('plantas ou desenhos')

  const assunto = v.emailAssunto
    .replace(/^((re|fw|fwd|enc|res)\s*:\s*)+/i, '')
    .replace(/\[PED-[A-Za-z0-9]+\]/g, '')
    .replace(/(pedido de )?or[çc]amento\s*[-:]?\s*/i, '')
    .trim()
  // Designação: o assunto, se disser alguma coisa; senão, o tipo de trabalho + a obra + o local
  const nomesTipo = {
    'estrutura-metalica': 'Estrutura metálica',
    'cobertura-fachada': 'Cobertura / fachada',
    serralharia: 'Serralharia',
    caldeiraria: 'Caldeiraria',
    outro: 'Pedido de orçamento',
  }
  const obra = (lower.match(/\b(armaz[ée]m|pavilh[ãa]o(?: industrial)?|nave(?: industrial)?|f[áa]brica|oficina|garagem|hangar|edif[íi]cio|moradia|escola)\b/) || [])[1]
  let designacao = assunto.length >= 4 && !/^(pedido|or[çc]amento|cota[çc][ãa]o|proposta)$/i.test(assunto) ? assunto : ''
  if (!designacao) designacao = [nomesTipo[tipo], obra ? `para ${obra}` : '', local ? `em ${local}` : ''].filter(Boolean).join(' ')
  designacao = designacao.charAt(0).toUpperCase() + designacao.slice(1)

  // Descrição: o pedido original e as respostas, sem saudações, assinaturas nem texto citado
  const partes = String(v.emailTextoOriginal ?? v.emailTexto).split(/\n(?=--- )/)
  const descricao = [corpoUtil(partes[0])]
  const respostas = (v.historicoRespostas || '').split(/\n?(?=--- )/).filter((b) => b.startsWith('--- Resposta'))
  respostas.forEach((b, i) => {
    const txt = corpoUtil(b.replace(/^--- .*---\n?/, ''))
    if (txt) descricao.push(`Resposta ${i + 1} do cliente: ${txt}`)
  })
  if ((v.anexos || []).length) descricao.push(`Anexos: ${v.anexos.map((a) => a.nome).join(', ')}.`)

  return {
    clienteNome: empresa || v.emailNomeRemetente || '',
    clienteEmail: v.emailRemetente || '',
    designacaoObra: designacao.slice(0, 120),
    localObra: local,
    tipoTrabalho: tipo,
    prazoPretendido: prazo,
    descricaoPedido: descricao.filter(Boolean).join('\n\n').slice(0, 3000),
    dadosCompletos: falta.length === 0,
    dadosEmFalta: falta.length ? falta.map((f) => `- ${f.charAt(0).toUpperCase() + f.slice(1)}`).join('\n') : '',
    iaObservacoes: 'Extração por regras simples (sem chave da API do Claude). Confirme todos os campos.',
  }
}

function registarWorkers(zeebe) {
  prepararClaude()
  zeebe.createWorker({
    taskType: job('extrair-pedido-ia'),
    timeout: 120000,
    taskHandler: async (job) => {
      const v0 = job.variables
      // Junta ao histórico a resposta do cliente que acabou de chegar (se houver)
      let historicoRespostas = v0.historicoRespostas || null
      // Se foi o comercial a pedir mais dados na revisão, a IA fica a saber o que foi pedido
      if (v0.pedirMaisDados && v0.dadosEmFalta) {
        const pedido = `--- Informação pedida ao cliente pelo comercial ---\n${v0.dadosEmFalta}`
        historicoRespostas = historicoRespostas ? `${historicoRespostas}\n\n${pedido}` : pedido
      }
      if (v0.respostaClienteTexto) {
        const bloco = `--- Resposta do cliente (${v0.respostaClienteData || ''}) ---\n${v0.respostaClienteTexto}`
        historicoRespostas = historicoRespostas ? `${historicoRespostas}\n\n${bloco}` : bloco
      }
      // Junta os anexos da resposta aos do pedido original
      const anexos = [...(v0.anexos || []), ...(v0.respostaAnexos || [])]
      // A IA lê o email original, todas as respostas e todos os anexos
      const v = { ...v0, anexos, historicoRespostas, emailTextoOriginal: v0.emailTexto, emailTexto: historicoRespostas ? `${v0.emailTexto}\n\n${historicoRespostas}` : v0.emailTexto }
      const pedidoId = v0.pedidoId || `PED-${String(job.processInstanceKey).slice(-8)}`
      let dados
      let extracaoPor = 'regras simples'
      if (anthropic) {
        try {
          dados = await extrairComClaude(v)
          extracaoPor = `IA: ${process.env.ANTHROPIC_MODEL || 'claude-opus-5-5'}`
        } catch (e) {
          console.error('[IA] falhou, a usar regras:', e.message)
        }
      }
      if (!dados) dados = extrairPorRegras(v)
      console.log(`[IA] instância ${job.processInstanceKey} (${extracaoPor}):`, dados)
      const nLeituras = (v0.nLeiturasIA || 0) + 1
      return job.complete({
        ...dados,
        pedidoId,
        historicoRespostas,
        respostaClienteTexto: null,
        respostaAnexos: null,
        pedirMaisDados: false, // o pedido do comercial (se houver) já foi tratado
        anexos,
        anexosTexto: textoAnexos(anexos),
        nLeiturasIA: nLeituras,
        extracaoPor,
        dataExtracao: new Date().toISOString(),
        historico: juntar(
          v0.historico,
          evento(nLeituras > 1 ? 'Resposta do cliente lida pela IA' : 'Pedido lido pela IA', extracaoPor, { nota: dados.iaObservacoes || null })
        ),
      })
    },
  })
  vigiarPasta(zeebe)
  vigiarImap(zeebe)
  servirAnexos()
}

module.exports = { registarWorkers, extrairPorRegras, semCitacao }
