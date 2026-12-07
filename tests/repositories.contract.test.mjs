// Executa o contrato de repositórios contra a implementação de referência em memória.
// Adaptadores reais (legado e Microsoft 365) serão adicionados aqui em PRs próprios.
import { runRepositoryContract } from './helpers/repository-contract.mjs';
import { createInMemoryRepositories } from '../src/persistence/in-memory.ts';

runRepositoryContract('referência em memória', () => createInMemoryRepositories());
