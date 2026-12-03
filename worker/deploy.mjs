// Faz deploy do BPMN mais recente e de TODOS os formulários, de uma só vez,
// para o cluster definido no .env (o da professora com a opção B, ou o local com a opção A).
// Uso: npm run deploy
import 'dotenv/config'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { Camunda8 } from '@camunda8/sdk'

const AQUI = path.dirname(fileURLToPath(import.meta.url))
// Procura a pasta com o BPMN e a pasta forms/ (normalmente a pasta acima de worker/)
const temProjeto = (d) =>
  fs.existsSync(path.join(d, 'forms')) && fs.readdirSync(d).some((f) => f.endsWith('.bpmn'))
const DIR = [path.resolve(AQUI, '..'), AQUI, path.resolve(AQUI, '../..')].find(temProjeto)
if (!DIR) {
  console.error('Não encontrei a pasta com o .bpmn e a pasta forms/. Corra o comando dentro da pasta worker do projeto.')
  process.exit(1)
}

// Só o BPMN com o número de versão mais alto (os anteriores têm o mesmo id de processo)
const versao = (f) => Number((f.match(/_(\d+)\.bpmn$/) || [])[1] || 0)
const bpmn = fs.readdirSync(DIR).filter((f) => f.endsWith('.bpmn')).sort((a, b) => versao(b) - versao(a))[0]
const forms = fs.readdirSync(path.join(DIR, 'forms')).filter((f) => f.endsWith('.form'))

// Envia o conteúdo com o nome simples do ficheiro (sem o caminho do PC)
const recursos = [
  { name: bpmn, process: fs.readFileSync(path.join(DIR, bpmn)) },
  ...forms.map((f) => ({ name: f, form: fs.readFileSync(path.join(DIR, 'forms', f)) })),
]

if (!process.env.ZEEBE_GRPC_ADDRESS && !process.env.ZEEBE_ADDRESS) {
  console.error('Não encontrei o .env com o endereço do cluster (ZEEBE_GRPC_ADDRESS).')
  console.error(`O ficheiro tem de se chamar exatamente ".env" e estar em: ${process.cwd()}`)
  process.exit(1)
}
console.log(`Cluster: ${process.env.ZEEBE_GRPC_ADDRESS || process.env.ZEEBE_ADDRESS || 'localhost:26500'}`)
console.log(`A fazer deploy de ${bpmn} e ${forms.length} formulários (pasta ${DIR})...`)
const zeebe = new Camunda8().getZeebeGrpcApiClient()
try {
  const r = await zeebe.deployResources(recursos)
  console.log(`Deploy OK (${r.deployments.length} recursos):`)
  for (const d of r.deployments) {
    if (d.process) console.log(` - processo ${d.process.bpmnProcessId} versão ${d.process.version} (${d.process.resourceName})`)
    else if (d.form) console.log(` - formulário ${d.form.formId} versão ${d.form.version}`)
  }
} catch (e) {
  console.error('Deploy falhou:', e.message)
  process.exitCode = 1
} finally {
  await zeebe.close()
}
