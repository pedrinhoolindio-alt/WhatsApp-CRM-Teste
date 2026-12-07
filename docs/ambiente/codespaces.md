# Desenvolvimento pelo navegador com GitHub Codespaces

Escolha registrada por Pedro em 07/12/2026 (motivos em `docs/seguranca/revisao-pre-deploy.md`,
seção 5). Não precisa de conta nova: usa a conta do GitHub e a cota gratuita mensal dela.

## Abrir

1. No GitHub, no repositório: **Code → Codespaces → Create codespace on main**
   (ou na branch do PR que quer testar).
2. Espere a instalação terminar (`npm ci` roda sozinho na primeira vez).
3. No terminal do Codespace: `npm test` para conferir e `npm run dev` para subir o CRM.
4. Abra a aba **Portas** e clique no endereço da porta 3000.

A porta 3000 fica **privada** por padrão: só abre para quem está logado no GitHub como dono
do Codespace. Não mude a visibilidade para pública: o CRM mostra conversas reais e, no modo
dev com bypass, entra direto como administrador.

## Segredos (opcionais)

Em **GitHub → Settings → Codespaces → Secrets**, crie só os que for usar e libere para este
repositório. Eles viram variáveis de ambiente no Codespace; nunca ficam no repositório.

| Segredo | Para quê |
|---|---|
| `CRM_DEV_AUTH_BYPASS` = `true` | Entrar sem login no modo dev, enquanto não houver credencial do Firebase no Codespace. |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | Testar o login de verdade. Sem ele (e sem bypass), o login não funciona. |
| `CRM_STORAGE_BACKEND`, `CRM_ORGANIZATION_ID`, `CRM_POWER_AUTOMATE_URL` | Ligar a cópia para as planilhas do OneDrive. Sem eles, os dados ficam só em `data/`. |

Depois de criar ou mudar um segredo, reinicie o Codespace para ele valer.

> **Limitação atual (achado S5 / R2):** sem `FIREBASE_SERVICE_ACCOUNT_JSON`, o servidor
> **cai** assim que a tela carrega como administrador, porque a lista da equipe
> (`/api/users`) consulta o Firestore. Foi reproduzido com `CRM_DEV_AUTH_BYPASS=true` e sem
> credencial. Até o PR F1.2 entrar, o Codespace só é utilizável com o segredo do Firebase
> cadastrado. Depois do F1.2, o bypass sozinho basta (a lista da equipe fica vazia).

## WhatsApp

- Use um **número de teste**. O número oficial fica para produção: duas máquinas com a
  mesma sessão disputam a conexão.
- A sessão fica em `.baileys_auth/` dentro do Codespace e sobrevive quando ele é parado.
  Apagar o Codespace apaga a sessão (basta ler o QR de novo).
- O Codespace para depois de um tempo sem uso; o WhatsApp cai junto e volta ao rodar
  `npm run dev` de novo.

## Dados

`data/` (contatos, atribuições, anexos) fica no disco do Codespace e sobrevive a paradas,
mas não a apagar o Codespace. Conversas continuam só em memória (achado S3).

## Custos

A conta pessoal tem uma cota gratuita mensal de horas e de armazenamento do Codespaces.
Para não gastar à toa: pare o Codespace quando terminar e apague os que não usa mais.
O consumo aparece em **GitHub → Settings → Billing**.
