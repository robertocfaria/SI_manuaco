// Simula a chegada de um email com um pedido de orçamento: escreve um .eml na caixa de entrada.
// Uso: npm run email-teste            (pedido completo)
//      npm run email-teste -- incompleto
require('dotenv').config()
const fs = require('fs')
const path = require('path')
const pasta = path.resolve(process.env.PASTA_ENTRADA || './caixa-entrada')
fs.mkdirSync(pasta, { recursive: true })
const incompleto = process.argv[2] === 'incompleto'
const corpo = incompleto
  ? `Boa tarde,

Gostávamos de receber um orçamento para uma estrutura metálica para um armazém.
Podem dar-nos um preço?

Cumprimentos,
Ana Lopes
Lopes & Filhos, Lda`
  : `Bom dia,

A Construtora Vale do Sousa, Lda vem solicitar orçamento para a estrutura metálica de um pavilhão industrial
com 40 m x 20 m (800 m2) e 7 m de pé-direito, com pórticos em perfis HEA e cobertura em painel sandwich.
Local da obra: Felgueiras, Zona Industrial de Lagoa.
Precisamos da obra montada até 30/04/2027. Seguem em anexo as plantas e o projeto de estabilidade.

Com os melhores cumprimentos,
Rui Martins
Diretor de Obra
Construtora Vale do Sousa, Lda
Tel. 255 000 000`
const eml = `From: ${incompleto ? 'Ana Lopes <ana.lopes@exemplo.invalid>' : 'Rui Martins <rui.martins@valedosousa.invalid>'}
To: ${process.env.SMTP_USER || 'orcamentos@exemplo.invalid'}
Subject: Pedido de orçamento - ${incompleto ? 'armazém' : 'Pavilhão industrial Lagoa'}
Date: ${new Date().toUTCString()}
Message-ID: <teste-${Date.now()}@manuaco.local>
Content-Type: text/plain; charset=utf-8

${corpo}
`
const f = path.join(pasta, `pedido-${Date.now()}.eml`)
fs.writeFileSync(f, eml)
console.log('Email de teste criado em', f)
