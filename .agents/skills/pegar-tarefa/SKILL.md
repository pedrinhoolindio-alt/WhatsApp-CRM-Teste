---
name: pegar-tarefa
description: Pega a próxima issue do GitHub com a etiqueta antigravity no repositório pedrinhoolindio-alt/WhatsApp-CRM-Teste, implementa numa branch própria e abre um PR pequeno para revisão, sem merge e sem deploy. Use quando o Pedro digitar /pegar-tarefa ou pedir para pegar uma tarefa do Claude.
---

# Pegar tarefa

Siga o protocolo do `GEMINI.md` da raiz do repositório em todos os passos.
Se o Pedro passar um número de issue junto com o comando
(por exemplo `/pegar-tarefa 42`), use essa issue em vez de escolher.

## 1. Escolher a issue

1. Use as ferramentas do GitHub para listar as issues **abertas** de
   `pedrinhoolindio-alt/WhatsApp-CRM-Teste` com a etiqueta `antigravity`.
2. Ignore as que já têm um PR aberto ligado a elas ou um comentário
   "Antigravity: comecei".
3. Pegue a mais antiga. Se não houver nenhuma, diga isso ao Pedro e pare.

## 2. Ler tudo antes de começar

1. Leia o corpo da issue e **todos os comentários**.
2. Se faltar informação para fazer a tarefa com segurança, comente na issue
   com a pergunta e pare.
3. Comente na issue: `Antigravity: comecei. Branch antigravity/<n>-<assunto>.`

## 3. Implementar

1. Atualize a main: `git fetch origin main` e
   `git switch -c antigravity/<n>-<assunto> origin/main`.
2. Faça só o que a issue pede. Siga o estilo do código ao redor.
3. Quando fizer sentido, adicione ou ajuste um teste em `tests/`.
4. Rode `npm run lint`, `npm run build` e `npm test`. Corrija até passar.

## 4. Entregar

1. Faça commits pequenos e em português.
2. `git push -u origin antigravity/<n>-<assunto>` (nunca na main, nunca force).
3. Abra o PR para a `main` com o formato do `GEMINI.md`, com
   `Closes #<n>` e a etiqueta `antigravity`.
4. Confira o workflow "Validate CRM" do PR. Se falhar, corrija na mesma branch.
5. Comente na issue o link do PR e diga ao Pedro que está pronto para o
   Claude revisar.

## 5. Revisão

Quando o Pedro pedir para continuar uma tarefa já começada, leia de novo todos
os comentários e revisões do PR, corrija na mesma branch e responda a cada
comentário dizendo o que foi feito. **Nunca faça merge.**
