# Gera o modelo da planilha (crm-dados.xlsx) e o pacote de importação do fluxo
# (CRM-Armazenamento.zip) a partir da definição em pacote/.
# Uso: python3 power-automate/gerar.py   (precisa de openpyxl)
import json, os, sys, zipfile, re
from openpyxl import Workbook
from openpyxl.worksheet.table import Table, TableStyleInfo

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)

# Colunas lidas de src/storage/onedrive/repositories.ts (TABLE_COLUMNS), fonte única.
src = open(os.path.join(ROOT, 'src/storage/onedrive/repositories.ts'), encoding='utf-8').read()
block = src[src.index('export const TABLE_COLUMNS'):src.index('} as const')]
tables = {m.group(1): re.findall(r"'([^']+)'", m.group(2)) for m in re.finditer(r"(\w+): \[([^\]]+)\]", block)}
assert set(tables) == {'Contatos', 'Conversas', 'Mensagens', 'Anexos'}, tables

wb = Workbook()
wb.remove(wb.active)
for name, columns in tables.items():
    ws = wb.create_sheet(name)
    ws.append(columns)
    ws.append([''] * len(columns))  # o Excel exige ao menos uma linha de dados na tabela
    last = chr(ord('A') + len(columns) - 1)
    t = Table(displayName=name, ref=f"A1:{last}2")
    t.tableStyleInfo = TableStyleInfo(name="TableStyleMedium2", showRowStripes=True)
    ws.add_table(t)
    for i in range(len(columns)):
        ws.column_dimensions[chr(ord('A') + i)].width = 22
        for row in (1, 2):
            ws.cell(row=row, column=i + 1).number_format = '@'  # tudo como texto
wb.save(os.path.join(HERE, 'crm-dados.xlsx'))

pkg = os.path.join(HERE, 'pacote')
out = os.path.join(HERE, 'CRM-Armazenamento.zip')
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
    for base, _, files in os.walk(pkg):
        for f in sorted(files):
            full = os.path.join(base, f)
            json.load(open(full, encoding='utf-8'))  # valida JSON
            z.write(full, os.path.relpath(full, pkg))
print('ok:', out)
