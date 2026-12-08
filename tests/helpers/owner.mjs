// Credencial fictícia do proprietário, só para testes. O hash é gerado na hora pelo
// mesmo código do `npm run owner:hash`; nenhuma credencial real é usada.
import { hashOwnerPassword } from '../../src/owner-credentials.ts';

export const TEST_OWNER = {
  email: 'proprietario@exemplo.test',
  name: 'Proprietário de Teste',
  password: 'senha-ficticia-de-teste-123'
};
TEST_OWNER.hash = hashOwnerPassword(TEST_OWNER.password);

export const OWNER_ENV = {
  CRM_OWNER_EMAIL: TEST_OWNER.email,
  CRM_OWNER_NAME: TEST_OWNER.name,
  CRM_OWNER_PASSWORD_HASH: TEST_OWNER.hash
};
