// Visão geral reorganizada (14/12/2026): telefone legível e prévia sem a marcação crua do WhatsApp.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { formatPhone, plainPreview } from '../src/ui/overview-format.ts';

test('telefone brasileiro aparece formatado; o resto fica como veio', () => {
  assert.equal(formatPhone('558599588763'), '(85) 9958-8763');
  assert.equal(formatPhone('5585988112233'), '(85) 98811-2233');
  assert.equal(formatPhone('+1 555 0100'), '+1 555 0100');
});

test('prévia tira *negrito*, _itálico_ e ~riscado~ do WhatsApp', () => {
  assert.equal(plainPreview('*Pedro:* O curso de _IA_ é ~caro~ ótimo'), 'Pedro: O curso de IA é caro ótimo');
  assert.equal(plainPreview(''), '');
});

test('Visão geral não usa mais as faixas laranja de "Acesso rápido" nem a saudação repetida', () => {
  const app = fs.readFileSync('src/App.tsx', 'utf8');
  assert.ok(app.includes('<OverviewPage '));
  assert.ok(!app.includes('module-shortcuts'));
  assert.ok(!app.includes('module-recent'));
  assert.ok(!/<h2>Olá, /.test(app));
  const page = fs.readFileSync('src/ui/OverviewPage.tsx', 'utf8');
  assert.ok(!page.includes('module-section'), 'module-section pinta todo botão de laranja');
  assert.ok(page.includes('showReports ?'), 'atalho de BI só para quem pode ver relatórios');
});
