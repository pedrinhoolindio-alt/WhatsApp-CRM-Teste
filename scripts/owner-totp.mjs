// Gera o segredo da verificação em duas etapas do proprietário (CRM_OWNER_TOTP_SECRET).
// Nada é gravado em disco nem enviado pela rede: o segredo só aparece neste terminal.
//
// Uso: npm run owner:totp
//   1. Cadastre o segredo no app autenticador do celular (Google Authenticator, Microsoft
//      Authenticator, Authy...): "Inserir chave de configuração", tipo "baseado em tempo".
//   2. Cole o mesmo valor no segredo CRM_OWNER_TOTP_SECRET (Codespaces ou hospedagem).
//   3. Confira: o código mostrado abaixo deve bater com o do app neste momento.
import { generateTotpSecret, parseTotpSecret, totpCodeForStep, totpStep, totpUri } from '../src/totp.ts';

const account = (process.env.CRM_OWNER_EMAIL || 'proprietario').trim();
const secret = generateTotpSecret();
const key = parseTotpSecret(secret);

console.log('\nSegredo (cole em CRM_OWNER_TOTP_SECRET e no app autenticador):\n');
console.log(secret.match(/.{1,4}/g).join(' '));
console.log('\nOu, se o app aceitar endereço otpauth:// (não compartilhe, tem o segredo):\n');
console.log(totpUri(secret, account));
console.log(`\nCódigo agora, para conferir com o app: ${totpCodeForStep(key, totpStep(Date.now()))}`);
console.log('\nGuarde o segredo só nesses dois lugares. Se perder o celular, gere outro e troque a variável.');
