import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_PIPELINE_STAGES, PipelineStagesStore, validatePipelineStages } from '../src/crm/routes/deals.ts';

function tempFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-pipeline-stages-'));
  return { dir, file: path.join(dir, 'pipeline-stages.json') };
}

describe('configuração do funil comercial', () => {
  test('usa etapas padrão quando o arquivo ainda não existe', () => {
    const { dir, file } = tempFile();
    try {
      const store = new PipelineStagesStore(file);
      assert.deepEqual(store.list(), DEFAULT_PIPELINE_STAGES);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  test('salva etapas personalizadas, rótulos e ordem e persiste após reiniciar', () => {
    const { dir, file } = tempFile();
    try {
      const store = new PipelineStagesStore(file);
      const stages = [
        { id: 'novo_lead', label: 'Entrada', outcome: 'open' },
        { id: 'demo_agendada', label: 'Demonstração agendada', outcome: 'open' },
        { id: 'ganho', label: 'Fechado', outcome: 'won' },
        { id: 'perdido', label: 'Não convertido', outcome: 'lost' }
      ];
      store.save(stages);
      const restarted = new PipelineStagesStore(file);
      assert.deepEqual(restarted.list().map(({id,label}) => ({id,label})), stages.map(({id,label}) => ({id,label})));
      assert.equal(restarted.list()[1].id, 'demo_agendada');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  test('arquiva etapas omitidas sem apagar seus registros da configuração', () => {
    const { dir, file } = tempFile();
    try {
      const store = new PipelineStagesStore(file);
      store.save(DEFAULT_PIPELINE_STAGES.filter(stage => stage.id !== 'proposta'));
      assert.equal(store.list().some(stage => stage.id === 'proposta'), false);
      assert.equal(store.all().some(stage => stage.id === 'proposta' && stage.active === false), true);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  test('recusa ausência de etapas terminais, duplicidade e excesso de etapas', () => {
    const base = DEFAULT_PIPELINE_STAGES;
    assert.equal(validatePipelineStages(base.filter(stage => stage.id !== 'ganho')).ok, false);
    assert.equal(validatePipelineStages([...base, base[0]]).ok, false);
    assert.equal(validatePipelineStages(Array.from({ length: 21 }, (_, i) => ({ id: 'etapa_' + i, label: 'Etapa ' + i }))).ok, false);
  });
});
