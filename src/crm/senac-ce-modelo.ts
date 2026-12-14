// Modelo para simular o atendimento da Faculdade Senac Ceará: base do Copiloto e menu de
// atendimento. Tudo aqui saiu do site oficial (www.faculdadesenacce.com.br), lido em 14/12/2026,
// e do Edital nº 1/2027 do Processo Seletivo 2027.1 (05/10/2026), enviado pelo Pedro.
// O que o site não informa fica como "não informado no site": o Copiloto nunca deve inventar.
import type { KnowledgeBase, KnowledgeProduct } from './knowledge.js';
import type { ServiceMenu } from './service-menu.js';

const FONTE = 'Fonte: Edital nº 1/2027 (Processo Seletivo 2027.1) e site da Faculdade Senac Ceará, lido em 14/12/2026.';
const INSCRICAO = 'https://cloud.plataforma.senac.br/senacingressoacademico/#/cadastrar-inscricao/79/152';
const POS = 'https://www.faculdadesenacce.com.br/pos-graduacao/';
const DESCONTOS = 'Descontos (Edital 2027.1, valem durante todo o curso): 50% para trabalhadores do comércio e conselheiros; 50% para empresários do comércio e empresas contribuintes; 45% para conveniados, alunos e ex-alunos Senac, Sesc e escolas públicas.';
const PARCELAS = 'por parcela, 6 parcelas no semestre (Edital 2027.1). Quem se matricula com o semestre já começado paga as parcelas restantes. A 1ª parcela é paga na matrícula.';
const DIFERENCIAIS_GRAD = 'Currículo por projetos profissionais, Projeto Integrador de Extensão desde o início (problemas reais), aprendizagem ativa e integração entre ensino, pesquisa e extensão. Campus Aldeota com estacionamento para alunos, Restaurante Escola Mayú, Carteira SESC Universitário gratuita na matrícula e setor "Redes – Oportunidades e Carreiras" para estágio e emprego.';
const OBJECOES_GRAD = [
  'Preço: o site mostra os descontos de até 50% (trabalhador ou empresário do comércio) e 45% (aluno/ex-aluno Senac, Sesc, escola pública, conveniado). Perguntar se a pessoa se encaixa em algum.',
  'Falta de tempo: há turmas de manhã e de noite (conferir o turno do curso) e cursos de 2 anos. Perguntar qual turno cabe na rotina.',
  'Medo da prova: quem fez o Enem nos últimos 3 anos com redação 400 ou mais entra sem prova; graduado ou transferido entra com documentos; a prova é só uma redação on-line de 2 horas (aprova com 40 de 100 pontos). A inscrição é gratuita. Perguntar se já fez o Enem.',
  'Medo de a turma não abrir: o candidato pode escolher uma 2ª opção de curso na inscrição; se o turno pedido não for oferecido, a faculdade devolve todo o valor da matrícula.',
  'Dúvida sobre emprego: a faculdade tem o setor "Redes – Oportunidades e Carreiras" para estágio e emprego. Perguntar em que área quer trabalhar.'
].join('\n');

function grad(id: string, name: string, turno: string, duracao: string, horas: string, valor: string, descricao: string, atuacao: string, grau = 'Curso Superior de Tecnologia (tecnólogo)'): KnowledgeProduct {
  return {
    id: `senac-ce-${id}`, name, type: 'Graduação', active: true,
    description: `${descricao} Onde o formado atua: ${atuacao}`,
    price: valor ? `${valor} ${PARCELAS}` : 'O edital dá R$ 650,00 (área de Gestão) e R$ 700,00 (área de Tecnologia) por parcela, mas não diz em qual área está este curso: confirmar com a secretaria.',
    conditions: `${DESCONTOS} Inscrição gratuita, on-line: ${INSCRICAO}`,
    details: `${grau}. Turno: ${turno}. Duração: ${duracao}. Carga horária: ${horas}. Aulas presenciais de segunda a sexta no campus Aldeota (Fortaleza), com horas complementares virtuais; até 30% da carga horária pode ser em EaD. Início das aulas: 15/02/2027. ${FONTE}`,
    audience: 'Quem concluiu o ensino médio e quer um curso superior em Fortaleza.',
    differentials: DIFERENCIAIS_GRAD,
    objections: OBJECOES_GRAD
  };
}

export const SENAC_CE_PRODUCTS: KnowledgeProduct[] = [
  grad('administracao', 'Bacharelado em Administração', 'manhã e noite', '4 anos (8 semestres)', '3.200 horas', '',
    'Bacharelado com matriz por competências e projetos profissionais interdisciplinares; prepara para decidir e gerir com visão científica, técnica, social e econômica.',
    'órgãos públicos e privados, em chefia, assessoria, consultoria, planejamento e magistério. Profissão regulamentada, com conselho de classe.', 'Bacharelado'),
  grad('ia', 'Inteligência Artificial', 'manhã e noite', '2 anos e meio (5 semestres)', '2.000 horas', 'R$ 700,00',
    'Curso superior de gestão de IA: programação, algoritmos, aprendizado de máquina, análise de dados, ética e privacidade e gestão de projetos de IA.',
    'empresas de tecnologia, empresas que usam IA nos processos, bancos digitais e outros serviços.'),
  grad('ads', 'Análise e Desenvolvimento de Sistemas', 'manhã e noite', '2 anos e meio (5 semestres)', '2.000 horas', 'R$ 700,00',
    'Curso superior de Tecnologia em Análise e Desenvolvimento de Sistemas: analisar, desenvolver, testar, implantar e manter sistemas, e coordenar equipes de software.',
    'empresas de tecnologia, empresas em geral, ONGs, órgãos públicos e institutos de pesquisa.'),
  grad('seguranca', 'Segurança da Informação', 'manhã e noite', '2 anos e meio (5 semestres)', '2.000 horas', 'R$ 700,00',
    'Forma profissionais para analisar, projetar, implantar, testar e avaliar soluções que protegem a confidencialidade, a integridade e a disponibilidade das informações.',
    'consultorias, empresas de tecnologia e de diversos setores, ONGs, órgãos públicos, centros de pesquisa.'),
  grad('marketing', 'Marketing', 'manhã e noite', '2 anos (4 semestres)', '1.600 horas', 'R$ 650,00',
    'Forma profissionais para gerenciar produtos, serviços e marcas, planejar pesquisas e estratégias de comunicação e supervisionar o marketing.',
    'empresas da indústria, comércio e serviços, agências de marketing e institutos de pesquisa.'),
  grad('logistica', 'Gestão em Logística', 'manhã e noite', '2 anos (4 semestres)', '1.600 horas', 'R$ 650,00',
    'Prepara para planejar e gerenciar operações, processos e informações da cadeia produtiva.',
    'centros de distribuição, transportadoras, portos, aeroportos, indústrias, comércio e serviços.'),
  grad('financeira', 'Gestão Financeira', 'noite', '2 anos (4 semestres)', '1.600 horas', 'R$ 650,00',
    'Prepara para analisar resultados financeiros, montar orçamentos e avaliar fontes de financiamento e captação de recursos.',
    'consultorias, indústria, comércio e serviços, instituições financeiras e órgãos públicos.'),
  grad('rh', 'Gestão de Recursos Humanos', 'manhã e noite', '2 anos (4 semestres)', '1.600 horas', 'R$ 650,00',
    'Forma profissionais para planejar e gerenciar a gestão de pessoas, avaliação de desempenho e diagnóstico organizacional.',
    'consultorias, empresas de qualquer setor, órgãos públicos e instituições de ensino.'),
  grad('comercial', 'Gestão Comercial', 'manhã e noite', '2 anos (4 semestres)', '1.600 horas', 'R$ 650,00',
    'Forma coordenadores, gerentes e supervisores para educação, hotelaria, serviços e varejo.',
    'empresas de comércio e serviços, institutos de pesquisa e instituições de ensino.'),
  {
    id: 'senac-ce-mba-saude-digital', name: 'MBA em Gestão e Saúde Digital', type: 'Pós-graduação', active: true,
    description: 'Gestão aplicada à saúde com foco em transformação digital, tecnologias digitais, projetos em Saúde Digital e gestão de dados.',
    price: 'Não informado no site (remete à política de descontos). Encaminhar à secretaria.',
    conditions: `Exige diploma de graduação (tecnólogo, licenciatura ou bacharelado) e processo seletivo. Inscrição: ${POS}`,
    details: `Carga horária: 380 horas. Duração conforme o cronograma acadêmico. Modalidade e dias: não informados no site. ${FONTE}`,
    audience: 'Profissionais de nível superior que querem gestão, inovação e tecnologia aplicadas à saúde.',
    differentials: 'Projetos interdisciplinares unindo teoria e prática; docentes mestres, doutores e especialistas; foco em liderança e inovação em saúde.',
    objections: 'Preço ou horário: o site não informa. Oferecer falar com a secretaria e perguntar a melhor forma de contato.'
  },
  {
    id: 'senac-ce-pos-mkt-digital', name: 'Especialização em Marketing Digital e e-Commerce', type: 'Pós-graduação', active: true,
    description: 'Estratégias de marketing digital, planejamento de e-commerce, neuromarketing, UX, SEO, automação e decisões com base em dados.',
    price: 'Não informado no site. Encaminhar à secretaria.',
    conditions: `Exige diploma de curso superior (tecnólogo, licenciatura ou bacharelado). Inscrição: ${POS}`,
    details: `Duração: 12 meses. Carga horária: 360 horas. Modalidade e dias: não informados no site. ${FONTE}`,
    audience: 'Profissionais de gestão, marketing e comércio, empreendedores, empresários e graduados.',
    differentials: 'Teoria e prática integradas; docentes com experiência acadêmica e de mercado; formação alinhada às tendências do setor.',
    objections: 'Preço ou horário: o site não informa. Oferecer falar com a secretaria e perguntar a melhor forma de contato.'
  }
];

export const SENAC_CE_NOTES = [
  'Instituição: Faculdade Senac Ceará. Endereço: Av. Des. Moreira, 1301, Aldeota, Fortaleza (CE).',
  'Contatos: telefone (85) 3270-5400; WhatsApp (85) 99984-0161; e-mail faculdadesenac@ce.senac.br; site www.faculdadesenacce.com.br; Instagram @faculdadesenacce. Atendimento presencial no setor de Relacionamento com o Cliente (RCC) da faculdade ou de qualquer unidade Senac em Fortaleza.',
  `Processo Seletivo 2027.1 (Edital nº 1/2027), só para o 1º semestre de 2027. Inscrição on-line e gratuita (sem taxa): ${INSCRICAO}. Na inscrição dá para escolher uma 2ª opção de curso, caso a turma da 1ª não seja formada. Depois da inscrição, o candidato recebe as informações por e-mail.`,
  'Formas de ingresso (Edital 2027.1): 1) ENEM: notas dos últimos 3 anos; classificação pela média das 5 notas, com redação igual ou superior a 400; quem não se classifica pelo Enem passa a fazer a prova. 2) Graduado ou transferido: entrega da documentação pelo Ambiente do Candidato. 3) Prova: uma redação on-line, no ambiente do candidato, com 2 horas de duração, de 10 a 30 linhas, valendo 100 pontos; aprovação com 40 pontos ou mais.',
  'Quem não tem o ensino médio completo e comprovado não pode se matricular, mesmo aprovado.',
  'Matrícula: pelo Enem, logo após o resultado, das 9h às 20h, no Relacionamento com o Cliente; aprovados na prova, graduados e transferidos, até o início do semestre, das 8h às 20h, no Atendimento ao aluno. Vagas por ordem de classificação.',
  'Documentos para matrícula (originais ou cópias autenticadas): contrato assinado, pagamento da 1ª parcela, certificado de conclusão e histórico do ensino médio, RG, CPF, reservista (homens), comprovante de endereço com CEP, boletim do Enem (só para quem entrou pelo Enem). Graduados e transferidos: também diploma ou documentos de transferência. Menores de 18 anos assinam com o responsável legal. Procuração precisa de firma reconhecida.',
  'Valores (Edital 2027.1): cursos da área de Tecnologia, 6 parcelas de R$ 700,00 no semestre; área de Gestão, 6 parcelas de R$ 650,00. Matrícula com o semestre começado: paga as parcelas restantes.',
  DESCONTOS + ' Financiamento (FIES etc.): não informado no site nem no edital.',
  'Credencial Sesc Universitário: gratuita na matrícula, extensiva aos dependentes, com acesso aos serviços do Sesc pelo menor valor e descontos nos cursos abertos do Senac Ceará.',
  'Aulas: presenciais de segunda a sexta no campus Aldeota, com horas complementares virtuais; até 30% da carga horária pode ser em EaD. Início das aulas: 15/02/2027. A faculdade pode não abrir turma com poucos alunos; se o turno pedido não for oferecido, devolve todo o valor da matrícula.',
  'Extensão e cursos livres: o site da faculdade não lista. Não citar cursos que não estão nesta base. Datas de prova e calendário de matrícula: não informados no edital.',
  'Regra do atendimento: só afirmar o que está nesta base. Se a informação não estiver aqui, dizer que vai confirmar com a secretaria e perguntar o melhor horário para retorno.',
  FONTE
].join('\n');

/** Junta o modelo à base atual: atualiza pelo nome, nunca apaga o que já existe. */
export function mergeSenacKnowledge(base: KnowledgeBase): { base: KnowledgeBase; created: number; updated: number } {
  const products = [...base.products];
  let created = 0, updated = 0;
  for (const item of SENAC_CE_PRODUCTS) {
    const at = products.findIndex(p => p.id === item.id || p.name.toLowerCase() === item.name.toLowerCase());
    if (at >= 0) { products[at] = { ...item, id: products[at].id }; updated++; }
    else { products.push({ ...item }); created++; }
  }
  const types = [...base.types];
  for (const t of ['Graduação', 'Pós-graduação']) if (!types.includes(t)) types.push(t);
  const notes = base.notes.includes('Faculdade Senac Ceará') ? base.notes : [base.notes, SENAC_CE_NOTES].filter(Boolean).join('\n\n');
  return { base: { types, products, notes }, created, updated };
}

export const SENAC_CE_MENU: ServiceMenu = {
  enabled: true,
  intro: 'Como posso te ajudar? Responda com o número da opção:',
  options: [
    { key: '1', label: 'Cursos de graduação', handoff: false, reply: 'Temos 9 graduações no campus Aldeota, em Fortaleza:\n• Bacharelado em Administração (4 anos)\n• Inteligência Artificial (2 anos e meio)\n• Análise e Desenvolvimento de Sistemas (2 anos e meio)\n• Segurança da Informação (2 anos e meio)\n• Marketing (2 anos)\n• Gestão em Logística (2 anos)\n• Gestão Financeira (2 anos, à noite)\n• Gestão de Recursos Humanos (2 anos)\n• Gestão Comercial (2 anos)\n\nQual deles te interessa? Um atendente vai te passar os detalhes.' },
    { key: '2', label: 'Pós-graduação', handoff: false, reply: 'Pós-graduação com matrículas abertas:\n• MBA em Gestão e Saúde Digital (380 h)\n• Especialização em Marketing Digital e e-Commerce (12 meses, 360 h)\n\nÉ preciso ter diploma de graduação. Inscrição: ' + POS },
    { key: '3', label: 'Como entrar (Processo Seletivo 2027.1)', handoff: false, reply: 'A inscrição é on-line e gratuita. Você entra de uma destas formas:\n• Nota do Enem dos últimos 3 anos, com redação 400 ou mais (sem prova)\n• Como graduado ou transferido de outra faculdade\n• Prova de redação on-line, de 2 horas\n\nAs aulas começam em 15/02/2027. Inscrição: ' + INSCRICAO },
    { key: '4', label: 'Descontos e bolsas', handoff: false, reply: 'Descontos que valem o curso inteiro:\n• 50% para trabalhadores do comércio e conselheiros\n• 50% para empresários do comércio e empresas contribuintes\n• 45% para conveniados, alunos e ex-alunos Senac, Sesc e escolas públicas\n\nUm atendente confirma se você tem direito.' },
    { key: '5', label: 'Documentos para matrícula', handoff: false, reply: 'Para a matrícula (originais ou cópias autenticadas): RG, CPF, certificado e histórico do ensino médio, reservista (homens), comprovante de endereço com CEP e, se entrou pelo Enem, o boletim do Enem. Na matrícula você assina o contrato e paga a 1ª parcela. Menores de 18 anos vão com o responsável.' },
    { key: '6', label: 'Endereço e contatos', handoff: false, reply: 'Av. Des. Moreira, 1301, Aldeota, Fortaleza (CE).\nTelefone: (85) 3270-5400\nE-mail: faculdadesenac@ce.senac.br\nSite: www.faculdadesenacce.com.br' },
    { key: '7', label: 'Falar com um atendente', handoff: true, reply: 'Certo! Já te coloquei na fila e um atendente fala com você em instantes. Se quiser, conte aqui qual curso te interessa.' }
  ],
  footer: 'Pode me contar o que você procura que eu te ajudo. Digite 0 para ver o menu de novo ou 7 para falar com um atendente.',
  aiSdr: true,
  fallback: 'Para eu te direcionar, responda só com o número da opção. Se a sua dúvida não estiver no menu, digite 7 e um atendente responde.'
};
