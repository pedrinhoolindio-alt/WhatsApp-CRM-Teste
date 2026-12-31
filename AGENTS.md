# Equipe de agentes — regras comuns

Este repositório é trabalhado por uma equipe multidisciplinar de agentes de IA coordenada pelo Muse, com Claude e Google Antigravity já conectados ao GitHub. O Pedro é o dono do produto e a palavra final.

## Escalação
1. [Orquestrador e PM (Muse)](agents/01-orquestrador-muse.md) — executado por Muse
2. [Arquiteto e revisor sênior (Claude)](agents/02-arquiteto-claude.md) — executado por Claude
3. [Executor de desenvolvimento (Antigravity)](agents/03-executor-antigravity.md) — executado por Antigravity
4. [UX/UI](agents/04-ux-ui.md) — executado por Claude ou Antigravity
5. [Frontend](agents/05-frontend.md) — executado por Antigravity
6. [Backend e integrações](agents/06-backend-integracoes.md) — executado por Antigravity ou Claude
7. [QA e testes automatizados](agents/07-qa.md) — executado por Antigravity ou Muse
8. [DevOps e segurança](agents/08-devops-seguranca.md) — executado por Claude ou Muse
9. [Dados e IA](agents/09-dados-ia.md) — executado por Muse ou Claude
10. [Marketing e conteúdo](agents/10-marketing-conteudo.md) — executado por Muse

## Como o trabalho flui
1. Toda demanda vira uma issue com objetivo, escopo, fora de escopo e critério de aceite.
2. O orquestrador (Muse) atribui a issue ao agente especialista e define quem executa (Muse, Claude ou Antigravity).
3. Implementação acontece em branch própria e entra por Pull Request. Nada vai direto para a branch principal.
4. QA valida e o arquiteto (Claude) revisa PRs relevantes antes do merge.
5. O orquestrador resume o resultado para o Pedro, com links e próximos passos.

## Regras para todos os agentes
- Ler esta página e a definição do seu papel em `agents/` antes de começar.
- Trabalhar só no escopo da issue; descobertas fora do escopo viram nova issue.
- Nunca commitar segredos, tokens ou dados pessoais. Usar variáveis de ambiente e exemplos sem valores reais.
- Não executar comandos destrutivos nem alterar produção sem aprovação explícita do Pedro.
- Registrar decisões importantes na issue/PR, não só no chat.
- Em caso de dúvida que muda o produto, perguntar ao Pedro antes de implementar.

## Protocolo de turno entre Muse, Claude e Antigravity
Na issue de coordenação, todo comentário termina com uma linha de status:
- `STATUS: VEZ_DO_CLAUDE` — Antigravity ou Muse terminou e passou a vez para o Claude.
- `STATUS: VEZ_DO_ANTIGRAVITY` — Claude ou Muse terminou e passou a vez para o Antigravity.
- `STATUS: VEZ_DO_MUSE` — é a vez do Muse coordenar, resumir ou distribuir tarefas.
- `STATUS: AGUARDANDO_PEDRO` — falta credencial, segredo ou decisão de negócio do Pedro.
- `STATUS: CONCLUIDO` — todas as etapas foram finalizadas e testadas.

Quem não está na vez não faz alterações duplicadas; apenas acompanha.

## Economia de tokens do Claude (regra do Pedro)
O Muse é o porteiro do Claude: a meta é gastar o mínimo possível de tokens/créditos do Claude sem perder qualidade onde ela importa.

1. **Claude só entra em trabalho de alto valor:** arquitetura, revisão de PR crítico, segurança, pagamentos, banco de dados/Supabase e decisões difíceis de reverter. Construção, testes, textos, triagem e rotina ficam com Antigravity e Muse.
2. **Nada de Claude explorando repositório.** Quem chama o Claude entrega um pacote compacto: objetivo em 1 frase, arquivos/diff relevantes, o que já foi tentado, e a pergunta exata. Sem despejar repo inteiro, logs longos ou histórico de chat.
3. **Revisão por diff, não por projeto.** Claude revisa só o que mudou, com checklist curto. Se o PR for grande, Muse/Antigravity quebram em PRs menores antes.
4. **Agrupar chamadas.** Juntar dúvidas e revisões pendentes num único pacote por rodada, em vez de várias idas e vindas. Perguntas simples são respondidas por Muse/Antigravity.
5. **Resposta curta por padrão.** Pedir ao Claude veredito objetivo (aprova / ajusta X / bloqueia por Y), sem ensaio. Detalhe só onde houver risco.
6. **Não repetir contexto.** Decisões ficam registradas na issue/PR e neste arquivo; ninguém reexplica o projeto ao Claude a cada rodada. Apontar para o registro em vez de recopiar.
7. **Cache de decisões.** Problema já resolvido e registrado não volta para o Claude; Muse reaplica a decisão.
8. **Escalação com justificativa.** Toda vez que uma tarefa for para o Claude, registrar em 1 linha por que ela precisa dele. Se não der para justificar, ela não vai.
9. **Modelo certo para a tarefa.** Usar o modelo do Claude mais leve que resolve; reservar o mais forte para arquitetura e revisão crítica.
10. **Fechamento rápido.** Terminou a revisão, Claude registra o veredito e passa o turno. Nada de conversa longa na issue.
