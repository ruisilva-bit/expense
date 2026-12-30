# PATCH /api/transactions — caracterização do comportamento (antes da T304)

Escrito na T304, **antes** de mudar código, a partir da leitura integral do `PATCH` de
`src/app/api/transactions/route.ts` (commit `34a98dd`, linhas 656–1211). Serve de referência
para o SQL 19 (`update_transaction_v1`) e para a checklist manual em staging (antes/depois).

Notação: `old` = linha atual da transação; `next*` = valores pedidos ou herdados;
`imp(t, a)` = impacto na conta (`income → +a`, `expense → −a`, `transfer → 0`).
Todos os deltas usam `tryApply*Delta`: **delta 0 é no-op** (nem sequer chama o RPC).
Cada escrita era um pedido HTTP separado: uma falha a meio deixava estado parcial
(ex.: linha atualizada mas saldo não). É isso que a T304 corrige.

## 0. Prelúdio comum (todos os ramos)

| # | Verificação | Resposta |
|---|---|---|
| 1 | Sessão | 401 `Not signed in.` (ou erro de auth) |
| 2 | zod `updateTransactionSchema` (T202) | 400 (erros de validação). Garante: `transactionId` UUID; `amount` > 0 com ≤2 casas; `type` normalizado (`transfer_in/out → transfer`); `description` já sem tags reservadas (`null` se vazia); `date` `AAAA-MM-DD`; pelo menos um campo; `to_bank_account_id ≠ bank_account_id` quando ambos vêm. |
| 3 | `transactionId` vazio | 400 `transactionId is required.` (inalcançável depois do zod) |
| 4 | Ler `old` por id | 404 `Transaction not found.` |
| 5 | `ensureFamilyMember(old.family_id)` | 400 (erro BD) / 403 `Forbidden` |
| 6 | Contas visíveis (`getAccessibleAccountIds`) | 400 se falhar a carregar |
| 7 | `old.bank_account_id` visível | 403 `You do not have access to this account.` |

O ramo é escolhido por esta ordem: **(A) movimento de meta** se a descrição tiver
`[goal:<id>]` **e** `[goal-move:…]` (independentemente do `type`); senão **(C) transferência**
se `old.type` ou o `type` pedido for transferência; senão **(D) normal**.

## A. Movimento de meta (`[goal:<id>] [goal-move:allocate|release|spend]`)

Validações, por ordem:
1. `spend` usa `mutate_goal_spend_v1` (migração `20261230152847_goal_spend_mutations.sql`):
   mantém o goal/conta, permite montante/data/descrição/categoria/empréstimo/membros e ajusta
   goal, conta e efeito real da dívida numa transação com auditoria. As regras abaixo descrevem
   o caminho legado de `allocate`/`release`, que permanece em `update_transaction_v1`.
2. `getGoal`: meta existe **e** a conta da meta (`bank_account_id`, senão `account_id` legado)
   pertence a `old.family_id` (N-01) → senão 404 `Goal not found.` (ou mensagem de erro BD).
3. `nextAmount = |payload.amount|` ou `old.amount`; se 0 → 400 `Amount is required.`
   (só acontece com `old.amount` 0/nulo, porque o zod exige > 0).
4. `nextAccount = payload.bank_account_id ?? old.bank_account_id`: não existe → 404
   `Bank account not found.`; outra família → 400 `Bank account does not belong to this family.`;
   não visível → 403 `You do not have access to this account.`
5. Espelho legado `accounts` → 400 se falhar. (Comportamento antigo; o espelho deixou de existir na T407.)
6. `goalNext = goal.current_amount + reserveDelta`, com
   `reserveDelta = allocate ? next − old : old − next`; `goalNext < 0` → 400
   `O goal não tem saldo suficiente para essa alteração.`

Campos **ignorados** neste ramo: `type`, `assigned_to`, `member_ids`, `category_id`, `loan_id`,
`to_bank_account_id` (não há validação de membros).

Escritas (por esta ordem, não atómicas):
1. `transactions`: `bank_account_id = account_id = nextAccount`, `amount = nextAmount`,
   `date = payload.date ?? old.date ?? hoje`, `description = withGoalMoveTags(visível || fallback)`
   onde `visível = payload.description` (já limpo) ou `stripSystemTags(old.description)` (remove
   goal/recurring/transfer/loan/**members**: a tag `[members:]` perde-se) e
   `fallback = "Transferência para goal: <nome>"` (allocate) / `"Transferência do goal: <nome>"`
   (release), `<nome> = goal.name.trim() || "Goal"`. `withGoalMoveTags` colapsa espaços e acrescenta
   `[goal:<id>] [goal-move:<tipo>]`. `type`, `assigned_to`, `category_id` não mudam.
2. Saldos, com `imp_goal(allocate, a) = −a`, `imp_goal(release, a) = +a`:
   - mesma conta: `conta += −imp(old) + imp(next)`;
   - conta mudou: `contaAntiga −= imp(old)` e `contaNova += imp(next)`.
3. `goals`: `current_amount = goalNext`, `bank_account_id = nextAccount` (a meta muda de conta;
   se o update falhar repete com `account_id`). Erro → 400 `Failed to update goal.`

Resposta: `200 { transaction }` (colunas `id,family_id,bank_account_id,assigned_to,amount,type,
category_id,description,date,created_at`).

Exemplos (meta M com `current_amount` 100; conta X saldo 1000):

| Caso | Ação | Saldos esperados |
|---|---|---|
| allocate 50 em X | montante → 80 | X 1000 → 970; M 100 → 130 |
| allocate 50 em X | conta → Y (saldo 500) | X 1000 → 1050; Y 500 → 450; M 100, conta da meta = Y |
| release 30 em X | montante → 10 | X 1000 → 980; M 100 → 120 |
| release 30 em X, M = 10 | montante → 50 | 400 `O goal não tem saldo…` (nada muda) |
| allocate 50, M = 20 | montante → 10 | 400 (M ficaria −20) |

## B. Partes comuns aos ramos C e D (não-meta)

- `nextType = payload.type ?? normalizeType(old.type)` (`normalizeType`: `income`, transferências,
  tudo o resto = `expense`).
- `nextAmount = |payload.amount| ?? old.amount` (**sem** verificação de 0 aqui).
- `nextAssignedTo = payload.assigned_to` (se enviado; `null`/`""` = nenhum) senão `old.assigned_to`.
- `nextMemberIds = payload.member_ids` (únicos) se enviado; senão, se `assigned_to` foi enviado,
  `[nextAssignedTo]` ou `[]`; senão `effectiveMemberIds(old)` (tag `[members:]` ou `old.assigned_to`).
- `nextAssignedMember = nextAssignedTo || nextMemberIds[0] || null` (é o que fica em `assigned_to`).
- `descriçãoComMembros = withMemberIdsTag(visível, nextMemberIds || [nextAssignedMember])`.
- `nextType = expense` sem `nextAssignedMember` → 400 `Expense requires at least one member assignment.`
- Valida `nextAssignedTo` (se houver) e depois cada `nextMemberIds` (inclui os herdados!):
  não é da família → 400 `Assigned member does not belong to this family.`; `kind = system` → 400
  `System API users cannot be assigned to expenses or income entries.`

## C. Transferência (`old.type` ou `type` pedido é transferência)

1. Só um dos dois é transferência → 400
   `Changing a transfer into another type is not supported. Delete and recreate it.`
2. Registo `transfers`: pela tag `[transfer:<id>(:source|:dest)]`, senão (legado sem tag)
   `findLegacyTransfer` (mesma família, `source_account_id = old.bank_account_id`, mesmo
   `amount` e `date`, o mais recente). Não existe → 404 `Transfer metadata not found.`;
   outra família → 400 `Transfer does not belong to this family.`
3. Linhas ligadas: `transactions` da família com `description ilike '%[transfer:<id>%'`.
   `source` = 1.ª com lado `source` na (1.ª) tag; `dest` = 1.ª com lado `dest`; se faltar, por conta
   (`bank_account_id = transfer.source/dest`); se não houver nenhuma, `source = old`.
4. `editedSide` = lado da tag de `old`, senão `dest` se `old.bank_account_id = transfer.dest`,
   senão `source`.
5. Contas novas: partem de `transfer.source/dest`; `payload.bank_account_id` substitui o
   **destino** se `editedSide = dest` e não veio `to_bank_account_id`, senão a **origem**;
   `payload.to_bank_account_id` substitui o destino.
6. Destino vazio → 400 `Destination account is required for transfer.` (inalcançável);
   origem = destino → 400 `Transfer accounts must be different.`
7. Origem não existe → 404 `Source account not found.`; destino → 404
   `Destination account not found.`; alguma de outra família → 400
   `Transfer accounts must belong to the same family.`; alguma não visível → 403
   `You do not have access to one of the transfer accounts.` (a conta antiga do **outro** lado
   não precisa de ser visível). Espelho legado para as duas → 400 se falhar.
8. `oldAmount = transfer.amount` (nulo conta como 0); `nextAmount` vem da **transação** (B).

Escritas (por esta ordem, não atómicas):
1. Saldos: `origemAntiga += oldAmount`, `destinoAntigo −= oldAmount`,
   `origemNova −= nextAmount`, `destinoNovo += nextAmount` (cada um no-op se 0).
2. `transfers`: `source_account_id`, `dest_account_id`, `amount = nextAmount`,
   `date = payload.date ?? old.date ?? hoje`, `description = descriçãoComMembros` (com a tag
   `[members:]`, ao contrário do POST).
3. Apaga as linhas ligadas que não são `source` nem `dest` (sem mexer em saldos).
4. `source` e `dest` (update, ou insert se faltarem) com: `family_id`, `created_by = user_id =
   utilizador que edita`, `assigned_to = nextAssignedMember`, `amount = nextAmount`,
   `type = transfer`, `category_id = null`, `category = "Transfer"`, `date`, conta do lado e
   `description = (descriçãoComMembros ?? "Transfer to <destino>"/"Transfer from <origem>") +
   " [transfer:<id>:source|dest]"`. `category_id` e `loan_id` pedidos são ignorados.

Resposta: `200 { transaction, transactions: [source, dest], transfer_id }`, em que `transaction`
é a linha com o id editado (ou, se nenhuma, a do `editedSide`).

| Caso (A→B 100; A=1000, B=500, C=0) | Ação | Saldos esperados |
|---|---|---|
| montante | 100 → 150 | A 900 → 850; B 600 → 650 |
| origem (editar lado source) | `bank_account_id = C` | A 900 → 1000; C 0 → −100; B 600 |
| destino (editar lado dest) | `bank_account_id = C` | B 600 → 500; C 0 → 100; A 900 |
| ambas | `bank_account_id = C`, `to_bank_account_id = A` (lado source) | A 900 → 1100 (−(−100) +100); B 600 → 500; C 0 → −100 |
| tipo | `type = income` | 400 (nada muda) |

(Saldos iniciais da tabela já incluem a transferência original: A 900, B 600.)

## D. Normal (receita/despesa)

Validações, por ordem (depois de B):
1. Categoria antiga (`old.category_id`): lida só para `affects_loan`/nome; erros ignorados.
2. Categoria nova (`payload.category_id` se enviado, senão `old.category_id`; validada mesmo
   sem mudar): não existe → 404 `Category not found.`; outra família → 400
   `Category does not belong to this family.`
3. Conta nova (`payload.bank_account_id ?? old.bank_account_id`): 404 `Bank account not found.` /
   400 `Bank account does not belong to this family.` / 403
   `You do not have access to this account.`; espelho legado → 400 se falhar (antigo; removido na T407).
4. `requestedLoanId = payload.loan_id` (se enviado) senão a tag `[loan:]` antiga.
   `expense` + categoria nova `affects_loan` + sem empréstimo → 400
   `This category affects loan balance. Please select which loan to apply.`
5. Se `requestedLoanId`: não existe → 404 `Loan not found.`; outra família → 400
   `Loan does not belong to this family.` (validado mesmo quando não vai ser aplicado).

Escritas (por esta ordem, não atómicas):
1. `transactions`: `bank_account_id = account_id`, `assigned_to = nextAssignedMember`, `amount`,
   `type`, `category_id`, `category = nome da categoria nova ?? "Other"`,
   `description = descriçãoComMembros + " [loan:<id>]"` só se `nextLoanId`
   (`nextLoanId = expense && affects_loan(nova) ? requestedLoanId : null`); `date` só muda se
   enviada.
2. Saldo: mesma conta → `conta += −imp(oldType, old) + imp(nextType, next)`; conta mudou →
   `antiga −= imp(oldType, old)`, `nova += imp(nextType, next)`.
3. Empréstimo (`remaining_amount = greatest(0, remaining + delta)`):
   - `oldAffects = oldType expense && affects_loan(categoria antiga) && tag [loan:] antiga`;
     `newAffects = nextLoanId != null`.
   - Mesmo empréstimo antes e depois: **um só** delta `(oldAffects ? +old : 0) + (−next)`.
   - Senão: `oldAffects` → `empréstimoAntigo += old`; `newAffects` → `empréstimoNovo −= next`.
   - O empréstimo antigo não era validado (família/existência): se não existisse, a resposta era
     404 `Empréstimo não encontrado.` com a linha e o saldo já alterados.

Resposta: `200 { transaction }`.

| Caso (conta X = 1000; despesa 100 em X) | Ação | Saldos esperados |
|---|---|---|
| montante | 100 → 80 | X 900 → 920 |
| conta | X → Y (Y = 500) | X 900 → 1000; Y 500 → 400 |
| conta + montante | X → Y, 100 → 80 | X 900 → 1000; Y 500 → 420 |
| tipo | despesa → receita (100) | X 900 → 1100 |
| tipo + montante | receita 100 → despesa 30 (X = 1100) | X 1100 → 970 |
| data/descrição/categoria | só metadados | saldos iguais |
| empréstimo L (remaining 500), despesa 100 com L | montante → 150 | X 900 → 850; L 400 → 350 |
| empréstimo L → L2 (L2 = 300) | `loan_id = L2` | L 400 → 500; L2 300 → 200 |
| categoria sem `affects_loan` | `category_id = C2` | L 400 → 500; tag `[loan:]` removida |
| despesa com L → receita | `type = income` | X 900 → 1100; L 400 → 500 |

## E. Diferenças intencionais no `update_transaction_v1` (T304)

- Tudo numa só transação SQL: qualquer erro desfaz todas as escritas (sem estado parcial).
- Locks `FOR UPDATE`: transfers → transação → meta → contas por ordem de id → empréstimos por
  ordem de id. `goal.current_amount` e `transfers` passam a ser lidos sob lock.
- Os valores que o TS herda da linha antiga (descrição, membros, empréstimo, conta, montante,
  tipo, data) são reconfirmados em SQL; se a linha mudou entretanto → 409
  `Os dados da transação mudaram. Atualize a página e tente novamente.` O mesmo para o registo
  `transfers` (400 `Os dados da transferência mudaram…`, como na T303).
- Empréstimo **antigo** inexistente ou de outra família: o efeito antigo deixa de ser revertido
  nele (em vez de falhar a meio com 404); igual à T303.
- Quando há vários erros ao mesmo tempo, a ordem pode diferir (a visibilidade das contas é
  verificada em TS antes do RPC). As mensagens e os estados HTTP de cada erro mantêm-se.

## T403 — leituras pelas colunas e ligação recorrente (SQL 21c)

- A classificação do ramo (meta / transferência / normal), o empréstimo antigo e as linhas ligadas de uma
  transferência leem primeiro as colunas SQL 21 (`goal_id`, `goal_move_type`, `transfer_id`, `transfer_side`,
  `loan_id`) e só depois as tags (`coalesce(coluna, tag)`; TS: `effectiveTransactionMeta`, SQL: `21c`).
- **Ocorrência recorrente editada** (`recurring_id`/`recurring_occurrence_date` na coluna ou `[recurring:id:data]`
  na descrição): a ligação mantém-se. Antes, o TS tirava a tag e o SQL deixava as colunas, e a coluna e a tag
  divergiam. Agora o SQL repõe `[recurring:id:data]` no fim da descrição (ramos normal e movimento de meta).
  Linhas só com tag mantêm a tag (colunas ficam NULL até ao backfill).
- **Colunas de meta no ramo normal**: o ramo normal sempre largou as tags `[goal:]`/`[goal-move:]`; agora
  `goal_id`/`goal_move_type` passam a NULL no mesmo UPDATE, para coluna e tag ficarem coerentes e o
  comportamento visível não mudar (uma recorrência com meta editada deixa de mostrar a meta).
- Impacto visível: `recurringMonthPaid` (dashboard) conta as ocorrências editadas (antes saíam da soma ao perder a
  tag); `cleanupRecurringDuplicates` passa a agrupar também ocorrências editadas.
