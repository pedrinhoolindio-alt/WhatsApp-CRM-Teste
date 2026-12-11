// Concordância de gênero pelo primeiro nome, para a mensagem de boas-vindas.
// Conservador: só decide quando o nome está nestas listas de nomes brasileiros comuns e de um
// gênero claro (ou é um diminutivo em -inho/-inha). Nome ambíguo ou desconhecido → indefinido.

const MALE = new Set(`
adriano afonso alan alberto alessandro alex alexandre alisson anderson andre antonio arthur artur augusto bernardo breno bruno caio carlos cesar claudio cleber cristiano daniel danilo davi david diego diogo douglas eduardo elias emerson enzo erick everton fabiano fabio felipe fernando filipe flavio francisco gabriel geraldo gilberto gilmar giovani guilherme gustavo heitor helio henrique hugo igor isaac ivan jair jefferson joao joaquim jonas jonathan jorge jose josue julio juliano junior kaique kleber leandro leonardo lorenzo lucas luciano luis luiz manoel marcelo marcio marco marcos mario mateus matheus mauricio mauro miguel moises murilo nathan nelson nicolas otavio paulo pedro rafael raimundo raul renan renato ricardo roberto robson rodrigo rogerio romulo ronaldo rubens rubem samuel sandro sebastiao sergio silvio thiago tiago tomas valdir vagner wagner victor vinicius vitor wallace wellington wesley william willian yuri
`.trim().split(/\s+/));

const FEMALE = new Set(`
adriana alessandra alice aline amanda ana andrea andreia angela antonia beatriz bianca bruna camila carla carolina caroline catarina cecilia cintia clara claudia cristiane cristina daiane daniela debora denise eduarda elaine eliane elisa eloa emanuele emanuelly emilly fabiana fatima fernanda flavia francisca gabriela gabrielly giovana gisele helena heloisa ingrid isabel isabela isabella isadora jaqueline jessica joana julia juliana karina karla lais larissa laura leticia lidiane livia lorena luana lucia luciana luiza luisa manuela marcela marcia maria mariana marina marta mayara melissa michele milena monica natalia nicole patricia paula priscila rafaela raquel rebeca regina renata rita roberta rosa rosana rosangela sabrina sandra sara sarah silvia simone sofia sophia sonia stefany suelen tais tatiana tereza thais valentina valeria vanessa vera veronica vitoria viviane yasmin
`.trim().split(/\s+/));

export type NameGender = 'm' | 'f' | null;

export function genderOfFirstName(firstName: string): NameGender {
  const key = firstName.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]/g, '');
  if (key.length < 2) return null;
  if (MALE.has(key)) return 'm';
  if (FEMALE.has(key)) return 'f';
  if (/inho$/.test(key)) return 'm';
  if (/inha$/.test(key)) return 'f';
  return null;
}

/** Troca {bem-vindo} (ou {bem-vinda}, {bem-vindo(a)}) pela forma certa para o nome. */
export function fillGreetingGender(text: string, firstName: string): string {
  const gender = firstName ? genderOfFirstName(firstName) : null;
  // Também entende o texto já escrito como "bem-vindo(a)".
  return text.replace(/\{\s*(bem)-vind[oa](?:\(a\))?\s*\}|\b(bem)-vindo\(a\)/gi, (_m, b1: string, b2: string) => {
    const bem = b1 || b2;
    const word = gender === 'm' ? 'bem-vindo' : gender === 'f' ? 'bem-vinda' : 'bem-vindo(a)';
    return bem[0] === 'B' ? word[0].toUpperCase() + word.slice(1) : word;
  });
}
