// Prefixo único dos job types deste grupo (G06, PR01.1).
// O cluster da professora é partilhado: se dois grupos usarem o mesmo job type
// (ex.: "enviar-email"), o worker de um grupo apanha os jobs do outro.
// Tem de ser igual ao prefixo usado no BPMN (zeebe:taskDefinition type="...").
const PREFIXO_JOB = 'pr011-g06-'
const job = (nome) => PREFIXO_JOB + nome
module.exports = { PREFIXO_JOB, job }
