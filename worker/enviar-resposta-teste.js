// Simula a resposta do cliente ao pedido de dados em falta.
// Usa o código [PED-...] do último email "dados em falta" registado em saida/emails.log.
// Uso: npm run resposta-teste              (responde ao último pedido)
//      npm run resposta-teste -- PED-12345678
require('dotenv').config()
const fs = require('fs')
const path = require('path')
const pasta = path.resolve(process.env.PASTA_ENTRADA || './caixa-entrada')
const log = path.resolve(process.env.PASTA_SAIDA || './saida', 'emails.log')
let codigo = process.argv[2]
let assunto = ''
if (!codigo && fs.existsSync(log)) {
  const linhas = fs.readFileSync(log, 'utf8').split('\n').filter((l) => /^Assunto: .*dados em falta \[PED-/.test(l))
  const ultima = linhas[linhas.length - 1]
  if (ultima) {
    assunto = ultima.replace(/^Assunto: /, '')
    codigo = assunto.match(/\[(PED-[A-Za-z0-9]+)\]/)[1]
  }
}
if (!codigo) {
  console.error('Não encontrei nenhum pedido de dados em falta. Indique o código: npm run resposta-teste -- PED-xxxxxxxx')
  process.exit(1)
}
fs.mkdirSync(pasta, { recursive: true })
const eml = `From: Ana Lopes <ana.lopes@exemplo.invalid>
To: ${process.env.SMTP_USER || 'orcamentos@exemplo.invalid'}
Subject: Re: ${assunto || `dados em falta [${codigo}]`}
Date: ${new Date().toUTCString()}
Message-ID: <resposta-${Date.now()}@exemplo.pt>
Content-Type: text/plain; charset=utf-8

Boa tarde,

O armazém tem 30 m x 15 m e 6 m de altura, com cobertura em painel sandwich.
Fica em Lousada, na Rua da Indústria 12. Seguem em anexo as plantas.

Cumprimentos,
Ana Lopes
Lopes & Filhos, Lda

Em 01/12/2026, Manuaço escreveu:
> Para o podermos elaborar, precisamos ainda de: ...
`
const f = path.join(pasta, `resposta-${Date.now()}.eml`)
fs.writeFileSync(f, eml)
console.log(`Resposta de teste ao pedido ${codigo} criada em ${f}`)
