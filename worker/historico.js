// Histórico cronológico do pedido (variável `historico`, lista de eventos), mostrado na caixa
// "Histórico do pedido" de todos os formulários.
// As tarefas humanas acrescentam o seu evento com output mappings no BPMN (FEEL append);
// os workers acrescentam aqui os eventos automáticos (leitura pela IA, cotações, cálculo da proposta).
// Cada evento: { t (ISO, para ordenar), quando (dd/mm hh:mm), etapa, resultado, nivel (ok|ko|av|''), quem, nota }

const dd = (n) => String(n).padStart(2, '0')
// Mesma hora que o motor (UTC), para os eventos dos workers e dos formulários ficarem coerentes
const quando = (d) => `${dd(d.getUTCDate())}/${dd(d.getUTCMonth() + 1)} ${dd(d.getUTCHours())}:${dd(d.getUTCMinutes())}`

function evento(etapa, resultado, { nivel = '', quem = null, nota = null, data = new Date() } = {}) {
  const d = new Date(data)
  return { t: d.toISOString(), quando: quando(d), etapa, resultado, nivel, quem, nota }
}

// Junta eventos novos ao histórico (sem duplicar o mesmo t + etapa) e ordena por data
function juntar(historico, ...novos) {
  const lista = Array.isArray(historico) ? historico.slice() : []
  for (const e of novos.filter(Boolean)) {
    if (!lista.some((x) => x.t === e.t && x.etapa === e.etapa)) lista.push(e)
  }
  return lista.sort((a, b) => String(a.t).slice(0, 19).localeCompare(String(b.t).slice(0, 19)))
}

module.exports = { evento, juntar }
