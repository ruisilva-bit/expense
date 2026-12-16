# API do agente: fecho mensal

Este documento explica como o utilizador **Agent** pré-visualiza e confirma o fecho mensal, e como lê os eventos do ano.

- Substitua `https://<o-teu-dominio>` pelo endereço da aplicação.
- Todos os pedidos usam o cabeçalho `Authorization: Bearer <token do utilizador Agent>`.
- `familyId` é o identificador da família. O mês é sempre o primeiro dia do mês (`AAAA-MM-01`).
- Os valores são em euros, com no máximo 2 casas decimais (por exemplo, `1500.50`).

## Contas

As despesas do dia a dia são registadas nas contas **Conjunta**, **Rui** e **Jéssica**. As contas pessoais são também as donas dos rendimentos: o fecho cria a receita na conta pessoal de cada pessoa, transfere o excedente para a Conjunta e distribui-o pelas poupanças.

## 1. Ver a proposta do mês

Usa os rendimentos do último fecho confirmado (ou valores a zero, se ainda não houver fecho).

```bash
curl -s "https://<o-teu-dominio>/api/monthly-close?familyId=<familyId>&month=2026-12-01" \
  -H "Authorization: Bearer <token do utilizador Agent>"
```

Resposta: `{ input, plan, existingClose, closedPlan }`. Se `existingClose` não for `null`, o mês já está fechado e `closedPlan` traz as linhas do fecho confirmado (`lines` com `label`, `kind`, `ruleCents`, `finalCents` e ids de membro, categoria, contas e poupança, em cêntimos, mais `totalIncomeCents`); caso contrário é `null`.

## 2. Pré-visualizar com rendimentos concretos

```bash
curl -s -X POST "https://<o-teu-dominio>/api/monthly-close?preview=1" \
  -H "Authorization: Bearer <token do utilizador Agent>" \
  -H "Content-Type: application/json" \
  -d '{
    "familyId": "<familyId>",
    "month": "2026-12-01",
    "incomes": [
      { "memberId": "<memberId>", "categoryId": "<categoryId de rendimento>", "amount": 1500 },
      { "memberId": "<memberId>", "categoryId": "<categoryId de rendimento>", "amount": 150.5 }
    ],
    "overrides": { "events": 40 }
  }'
```

- `incomes`: no máximo 10 linhas; cada categoria tem de ser uma categoria de rendimento da família.
- `overrides` (opcional): altera apenas linhas de afetação, por chave (`goal:<goalId>` ou `events`), em euros. O resto nunca é alterável.
- O plano devolve `lines`, `totalIncomeCents`, `distributedCents`, `deficitCents` (em cêntimos) e `goalDeadlineUpdates`.

## 3. Confirmar o fecho

O corpo é o mesmo da pré-visualização, sem `?preview=1`. O servidor recalcula sempre o plano e não aceita linhas enviadas pelo cliente.

```bash
curl -s -X POST "https://<o-teu-dominio>/api/monthly-close" \
  -H "Authorization: Bearer <token do utilizador Agent>" \
  -H "Content-Type: application/json" \
  -d '{
    "familyId": "<familyId>",
    "month": "2026-12-01",
    "incomes": [
      { "memberId": "<memberId>", "categoryId": "<categoryId de rendimento>", "amount": 1500 }
    ]
  }'
```

Resposta `201`: `{ "closeId": "<id>" }`. Erros frequentes:

| Estado | `code` | Significado |
| --- | --- | --- |
| 400 | `plan_has_deficit` | Os rendimentos não chegam para as regras definidas. Não é criado nenhum movimento. |
| 409 | `close_already_exists` | O mês já foi fechado (pelo ecrã ou por outro pedido). |

## 4. Anular um fecho

```bash
curl -s -X POST "https://<o-teu-dominio>/api/monthly-close/<closeId>/void" \
  -H "Authorization: Bearer <token do utilizador Agent>" \
  -H "Content-Type: application/json" \
  -d '{ "familyId": "<familyId>" }'
```

Se algum movimento criado pelo fecho tiver sido editado ou eliminado entretanto, a resposta é `409` e nada é revertido.

## 5. Ler os eventos e as regras

```bash
curl -s "https://<o-teu-dominio>/api/monthly-close/events?familyId=<familyId>" \
  -H "Authorization: Bearer <token do utilizador Agent>"

curl -s "https://<o-teu-dominio>/api/monthly-close/rules?familyId=<familyId>" \
  -H "Authorization: Bearer <token do utilizador Agent>"
```

Os eventos são `{ id, name, month, day, amount }`. Criar, alterar e eliminar eventos (`POST`, `PATCH`, `DELETE` em `/api/monthly-close/events`) e alterar as regras (`PUT /api/monthly-close/rules`) é reservado aos proprietários da família.

## 6. Histórico de rendimentos por pessoa

Quanto cada pessoa recebeu por mês (últimos 12 meses) e por ano, separado em salário, subsídio de alimentação e outros rendimentos.

```bash
curl -s "https://<o-teu-dominio>/api/monthly-close/income-history?familyId=<familyId>&month=2026-12-01" \
  -H "Authorization: Bearer <token do utilizador Agent>"
```

- `month` (opcional): último mês da janela de 12 meses. Por omissão, o mês corrente.
- Cada rendimento conta no seu `reference_month`; sem ele, no mês da data (a partir do dia 20, no mês seguinte).
- Contam as receitas de todas as contas a que o utilizador tem acesso, incluindo contas arquivadas. Transferências não contam.
- A categoria «Salário» conta como salário, «Subsídio de alimentação» como subsídio; as restantes contam como outros.

Resposta (valores em cêntimos):

```json
{
  "month": "2026-12-01",
  "months": ["2026-01-01", "…", "2026-12-01"],
  "years": ["2026", "2025"],
  "people": [
    {
      "memberId": "<memberId>",
      "name": "Rui",
      "months": [{ "month": "2026-12-01", "salaryCents": 200000, "allowanceCents": 15000, "otherCents": 0, "totalCents": 215000 }],
      "years": [{ "year": "2026", "salaryCents": 2400000, "allowanceCents": 180000, "otherCents": 0, "totalCents": 2580000 }]
    }
  ]
}
```

As pessoas com conta pessoal aparecem primeiro, mesmo sem rendimentos. Rendimentos de outros membros aparecem numa entrada própria; rendimentos sem membro aparecem em «Sem membro» (`memberId: null`).

## 7. Registar despesas e receitas sem indicar membro

`POST /api/transactions` aceita despesas e receitas sem `assigned_to` nem `member_ids`. Nesse caso, o servidor atribui:

- numa conta pessoal (Rui, Jéssica), o dono da conta;
- na Conjunta, o membro de quem faz o pedido; se for o utilizador **Agent**, o primeiro proprietário humano da família (por data de entrada).

O mesmo se aplica à importação CSV e às despesas recorrentes (`POST /api/recurring-transactions`). Os pedidos que indiquem membros continuam a ser aceites tal como antes.

```bash
curl -s -X POST "https://<o-teu-dominio>/api/transactions" \
  -H "Authorization: Bearer <token do utilizador Agent>" \
  -H "Content-Type: application/json" \
  -d '{ "familyId": "<familyId>", "bank_account_id": "<conta>", "type": "expense", "amount": 23.4, "category_id": "<categoria>", "date": "2026-12-16" }'
```
