# API do agente — referência completa

Referência de todos os endpoints que o utilizador de sistema **Agent** (o agente do Telegram) pode usar. Está escrita a partir do código das rotas (`src/app/api/**`) e dos esquemas de validação (`src/lib/validation/*`).

Convenções gerais:

- `https://<o-teu-dominio>` é o endereço da aplicação; `<token>` é o token do Agent; `<familyId>` é o identificador da família.
- **Montantes em euros** (número JSON, máximo 2 casas decimais, por exemplo `21` ou `23.4`), exceto onde o campo termina em `Cents` (cêntimos inteiros, só em respostas do fecho mensal e do painel).
- **Datas** `AAAA-MM-DD`. O **mês** do fecho e do painel é sempre o primeiro dia (`AAAA-MM-01`); em `/api/budgets` é `AAAA-MM`. «Hoje» é o dia em Europe/Lisbon.
- Os ids são UUID. Os pedidos com corpo usam `Content-Type: application/json`.
- Respostas de erro: `{ "error": "mensagem em PT-PT" }`; erros de validação: `{ "error": "Dados inválidos.", "fields": [{ "path": "amount", "message": "..." }] }`; erros inesperados trazem `error` genérico («Ocorreu um erro. Tente novamente.») mais `requestId` (a causa fica só no registo do servidor). Esta resposta genérica pode vir com `400`, `404`, `409`, `500` ou `503`, conforme a rota: o agente deve decidir pelo estado HTTP e, quando existir, pelo `code`, nunca pelo texto de `error`.

## Resumo dos endpoints

Autorização: «membro» = qualquer membro da família (o Agent é membro); «dono» = só proprietários da família (`family_members.role = 'owner'`). O Agent é criado com o papel `member`, por isso **não** consegue as operações marcadas «dono» (ver «O que o Agent não pode fazer» abaixo).

| Método | Caminho | Quem | Para quê |
| --- | --- | --- | --- |
| GET | `/api/families` | autenticado | Famílias do utilizador e o seu papel |
| GET | `/api/family-members?familyId=` | membro | Membros da família (ids para `assigned_to`) |
| GET | `/api/bank-accounts?familyId=[&includeArchived=1]` | membro | Contas (sem saldos: a API não os expõe) |
| POST | `/api/bank-accounts` | membro | Criar conta |
| PATCH | `/api/bank-accounts` | membro (nome) / dono da conta (acessos) | Mudar nome ou acessos (o saldo não é gerido pela app) |
| DELETE | `/api/bank-accounts` | dono da conta, nunca o Agent | Eliminar conta |
| GET | `/api/categories?familyId=` | membro | Listar categorias |
| POST / PATCH / DELETE | `/api/categories` | membro | Criar, alterar, eliminar categoria |
| GET | `/api/transactions?familyId=…` | membro | Listar movimentos (filtros e paginação) |
| POST | `/api/transactions` | membro | Criar despesa, receita ou transferência |
| PATCH | `/api/transactions` | membro | Alterar movimento |
| DELETE | `/api/transactions` | membro | Eliminar movimento |
| GET | `/api/transactions/export?familyId=&from=&to=` | membro | CSV do período |
| POST | `/api/transactions/import` | membro | Importar linhas (pré-visualização ou criação) |
| GET | `/api/dashboard?familyId=` | membro | Números do painel do mês |
| GET / POST | `/api/goals/card-movements` | membro com acesso à conta | Histórico, devolução do cartão e anulação (POST com `Idempotency-Key`) |
| GET | `/api/goals?familyId=` | membro | Listar poupanças |
| POST / PATCH / DELETE | `/api/goals` | membro | Criar, alterar, eliminar poupança; movimentos `allocate`/`release`/`spend` (PATCH com `Idempotency-Key`) |
| GET | `/api/loans?familyId=` | membro | Empréstimos e pagamentos |
| POST / PATCH / DELETE | `/api/loans` | membro | Criar, alterar, eliminar empréstimo |
| POST / DELETE | `/api/loan-payments` | membro | Registar / anular pagamento de empréstimo |
| GET | `/api/recurring-transactions?familyId=` | membro | Listar recorrentes |
| POST | `/api/recurring-transactions` | membro | Criar recorrente, ou `{action:"recalculate"}` |
| PATCH / DELETE | `/api/recurring-transactions` | membro | Alterar / eliminar recorrente |
| GET / PUT / DELETE | `/api/budgets` | membro (GET) / dono | Orçamentos por categoria |
| GET | `/api/monthly-close?familyId=&month=` | membro | Proposta ou fecho do mês |
| POST | `/api/monthly-close[?preview=1]` | membro | Pré-visualizar / confirmar fecho |
| POST | `/api/monthly-close/<closeId>/void` | membro | Anular fecho |
| GET / PUT | `/api/monthly-close/rules` | membro / dono | Regras do fecho |
| POST / DELETE | `/api/monthly-close/rules/fixed` | dono | Valor fixo de uma conta por mês |
| GET / POST / PATCH / DELETE | `/api/monthly-close/events` | membro / dono | Eventos anuais |

Criar, alterar e eliminar famílias e membros (`POST/PATCH/DELETE /api/families` e `/api/family-members`) é reservado a donos e não é para o agente.

### O que o Agent não pode fazer

O Agent (`kind = system`, papel `member`) recebe `403` em:

- **Eliminar contas** (`DELETE /api/bank-accounts`): impossível para o Agent, mesmo que lhe seja dado o papel de proprietário, porque a rota exclui sempre os utilizadores de sistema desta ação (`ensureAccountOwner` com `allowSystem: false`). Tem de ser feita por uma pessoa na aplicação.
- **Saldos das contas**: ninguém os lê nem altera pela API (nem o Agent, nem pessoas). `balance` em `POST`/`PATCH /api/bank-accounts` → `400` `O saldo das contas não é gerido pela app.`
- **Alterar os acessos de uma conta** (`visible_user_ids`, `owner_user_ids`): o Agent só o consegue se tiver o papel de proprietário da família; com o papel `member` recebe `403`.
- **Orçamentos**: `PUT` e `DELETE /api/budgets` (só dono).
- **Fecho mensal**: `PUT /api/monthly-close/rules`, `POST/DELETE /api/monthly-close/rules/fixed` e `POST/PATCH/DELETE /api/monthly-close/events` (só dono).
- **Famílias e membros**: criar, alterar ou eliminar (só dono).

Tudo o resto deste documento (movimentos, categorias, poupanças, empréstimos, recorrentes, fecho e anulação do fecho, exportação, importação, criar contas e mudar o nome) está ao alcance de qualquer membro, Agent incluído.

**Dar ao Agent o papel de proprietário** (para ele gerir eventos, regras e orçamentos): um proprietário humano abre «Famílias», na secção «Utilizadores API» clica em **Editar** no Agent, escolhe **Proprietário** em «Role» e grava (corresponde a `PATCH /api/family-members` com `{ memberId, role: "owner" }`). Em alternativa, no SQL Editor do Supabase: `update family_members set role = 'owner' where id = '<memberId do Agent>';`. Atenção: um Agent proprietário passa a poder também gerir famílias e membros, e continua sem poder eliminar contas. Sem esta alteração, o Agent deve pedir ao utilizador para fazer essas operações na aplicação.

## 1. Autenticação e token do utilizador Agent

Todos os pedidos usam `Authorization: Bearer <token>`. O servidor valida o token com o Supabase Auth (`auth.getUser(token)`); sem cabeçalho `Authorization`, cai para o cookie de sessão do browser (que o agente não tem). O token é o **access token do Supabase Auth** do utilizador Agent.

1. **Criar o utilizador (uma vez, por um dono).** Em «Família», adicionar um membro do tipo *utilizador de sistema* («só para a API») com email e palavra-passe (mínimo 8 caracteres), ou `POST /api/family-members` com `{ "familyId", "name": "Agent", "kind": "system", "email", "password", "role": "member" }` (dono). O email tem de ser novo; fica um utilizador Supabase marcado como `system`.
2. **Obter o token.** Pedido de palavra-passe ao Supabase Auth do projeto (a chave pública *anon* é a mesma do `NEXT_PUBLIC_SUPABASE_ANON_KEY`; não é um segredo de servidor):

```bash
curl -s -X POST "https://<projeto>.supabase.co/auth/v1/token?grant_type=password" \
  -H "apikey: <chave anon pública>" -H "Content-Type: application/json" \
  -d '{ "email": "<email do Agent>", "password": "<palavra-passe do Agent>" }'
```

   A resposta traz `access_token` (usar como `<token>`), `refresh_token` e `expires_in` (por omissão 3600 s). Quando expira, renovar com `?grant_type=refresh_token` e `{ "refresh_token": "<...>" }`, ou repetir o pedido de palavra-passe. Um token expirado ou inválido devolve `401`. A mensagem pode trazer uma referência (por exemplo «Token inválido. (ref: …)»): o agente deve reconhecer o `401` pelo estado HTTP, não pelo texto.
3. **Descobrir os ids.** `GET /api/families` → `familyId`; depois `GET /api/bank-accounts`, `GET /api/categories` e `GET /api/family-members` para ids de contas, categorias e membros. Guardar estes ids; só mudam quando se cria ou apaga algo.

Nunca guardar a palavra-passe nem o token em repositórios ou mensagens.

```bash
curl -s "https://<o-teu-dominio>/api/families" -H "Authorization: Bearer <token>"
# { "families": [ { "id": "<familyId>", "name": "Casa", "role": "member" } ] }
```

## 2. Modelo de contas

- **Conjunta** (sem dono): despesas e receitas comuns da casa.
- **Rui** e **Jéssica** (contas pessoais, com `owner_member_id`): rendimentos de cada pessoa e despesas pessoais.
- Uma conta **arquivada** deixa de aceitar movimentos novos, poupanças, empréstimos ou recorrentes: qualquer escrita devolve `404` `Conta não encontrada.` Os movimentos antigos continuam visíveis nas listagens, exportação e histórico. `GET /api/bank-accounts` só lista as ativas, a menos que se passe `includeArchived=1`.
- **Saldos**: nem a aplicação nem a API expõem os saldos das contas (não fazem sentido neste momento e estavam sempre errados). Nenhuma resposta traz `balance`, `balanceCents` ou `balance_after`, e enviar `balance` a `POST`/`PATCH /api/bank-accounts` devolve `400` `O saldo das contas não é gerido pela app.` A base de dados continua a mantê-los internamente, mas o agente **não** deve falar de saldos de contas ao utilizador; para «quanto ainda posso gastar» usar `summary.availableCents` do painel (§8).
- A visibilidade por conta (`visible_user_ids`) pode esconder uma conta a utilizadores humanos (`403` `Não tem acesso a esta conta.`), mas **não se aplica ao Agent**: um utilizador de sistema vê todas as contas da família.
- Despesas e receitas **sem membro** recebem, ao serem **criadas**, um membro por omissão: o dono da conta numa conta pessoal; na Conjunta, o membro de quem pede (se for o Agent, o primeiro proprietário humano da família, ou, na falta, o primeiro membro humano). O mesmo vale para a importação CSV e para a criação de recorrentes. Na **edição** (`PATCH /api/transactions`) o membro por omissão só se aplica a **despesas** antigas sem membro; receitas não. Na edição de uma recorrente (`PATCH /api/recurring-transactions`) não há membro por omissão: uma recorrente sem membro devolve `400` `A despesa recorrente exige pelo menos um membro atribuído.`, por isso enviar `assigned_to` ou `member_ids`.

## 3. Receitas rápidas (frases do Telegram)

Passo comum: ter `familyId`, o id da conta Conjunta, e procurar a categoria pelo nome (sem distinguir maiúsculas) em `GET /api/categories?familyId=` (campo `name`, `type` = `expense` ou `income`).

| Frase | Chamadas |
| --- | --- |
| «Continente 21€ 12/12» | `POST /api/transactions` com `bank_account_id` = Conjunta, `type: "expense"`, `amount: 21`, `category_id` = categoria «Supermercado» (ou a mais próxima), `description: "Continente"`, `date: "<ano corrente>-12-12"` |
| «Gastei 8,50 em café ontem» | igual, `amount: 8.5`, `date` = ontem (Europe/Lisbon) |
| «Recebi 1500 de salário na conta do Rui» | `POST /api/transactions` `type: "income"`, `bank_account_id` = conta Rui, `category_id` = «Salário» |
| «Passa 100 para a poupança X» | `GET /api/goals` para o `goalId`; `PATCH /api/goals` `movement_type: "allocate"` (ver §10) com `Idempotency-Key` novo. O dinheiro sai sempre da conta da própria poupança (`bank_account_id` da poupança), não de uma conta à escolha |
| «Quanto gastámos este mês?» | `GET /api/dashboard?familyId=…` → `summary.spentCents`, `summary.availableCents`, `summary.byCategory` |
| «Quanto gastámos este ano?» / «Quanto ganhou o Rui este ano?» | `GET /api/dashboard?familyId=…&period=year[&year=2026]` → `summary.spentCents` (contra `fixedCents` = soma dos fixos em vigor em cada um dos 12 meses), `summary.incomeByMember[]`, `months[]` |
| «Últimas 10 despesas» | `GET /api/transactions?familyId=…&pageSize=10` |
| «Apaga o último movimento» | listar com `pageSize=1`, confirmar com o utilizador, `DELETE /api/transactions` com `transactionId` |
| «Muda o Continente de ontem para 23,40» | listar com `dateFrom`/`dateTo`, `PATCH /api/transactions` `{ transactionId, amount: 23.4 }` |
| «Fecho de janeiro» | `GET /api/monthly-close?familyId=…&month=2026-01-01` (ver se já está fechado) → `POST /api/monthly-close?preview=1` com os rendimentos → mostrar o plano → só com confirmação `POST /api/monthly-close` com o mesmo corpo |
| «Paguei o seguro do Audi 245€ da poupança» | `GET /api/goals` → poupança pelo nome; `PATCH /api/goals` `movement_type: "spend"` com `Idempotency-Key` novo (receita completa em §10.1). Não conta para os fixos do mês |
| «Paguei 600 do terreno com a poupança» (sem poupança própria) | `POST /api/transactions` `type: "expense"`, categoria «Terreno 🏡», `paid_from_savings: true`. Fica fora dos fixos e aparece em «Pago com poupanças» no painel; não mexe em nenhuma poupança |
| «Essa despesa foi paga com poupanças» / «afinal não foi» | `PATCH /api/transactions` `{ transactionId, paid_from_savings: true }` ou `false` (só a marca muda; saldos intactos) |
| «Paguei 350 do empréstimo do carro» | `GET /api/loans` para o `loanId`; `POST /api/loan-payments` `{ loanId, amount: 350, bank_account_id: <conta> }` |

Regras práticas: não inventar categorias (listar primeiro); repetir um pedido de criação **cria um duplicado** (só os movimentos de poupanças são idempotentes), por isso, depois de um erro de rede, listar antes de repetir; pedir confirmação antes de `DELETE` e de confirmar um fecho.

## 4. Tabela de erros

| Estado | Mensagem / `code` | Quando |
| --- | --- | --- |
| 400 | `Dados inválidos.` + `fields` | Falha de validação (montante, data, UUID...). Corrigir o campo indicado em `fields[].path` |
| 400 | `Corpo do pedido inválido.` | JSON malformado |
| 400 | `O saldo das contas não é gerido pela app.` | `balance` enviado a `POST`/`PATCH /api/bank-accounts`: os saldos não são expostos nem geridos; tirar o campo |
| 400 | `O identificador da família é obrigatório.` | Falta `familyId` na query |
| 400 | `A despesa exige pelo menos um membro atribuído.` | Despesa sem membro que não pôde ser resolvido |
| 400 | `plan_has_deficit` | Fecho: rendimentos insuficientes para as regras |
| 400 | `É necessária uma chave Idempotency-Key UUID v4 para movimentos financeiros.` | `PATCH /api/goals` com movimento sem `Idempotency-Key` (ou `operation_id`) UUID v4 válido |
| 401 | `Falta o token de autenticação.` / `Token inválido. (ref: …)` / `Sessão não iniciada.` | Token em falta, expirado ou inválido: obter um novo. Reconhecer pelo estado `401`, não pelo texto (pode trazer `(ref: …)`) |
| 403 | `Acesso negado.` | O utilizador não é membro desta família |
| 403 | `Só os proprietários podem executar esta ação.` | Ação reservada a donos |
| 403 | `Não tem acesso a esta conta.` | Conta escondida ao utilizador |
| 404 | `Conta não encontrada.` | Conta inexistente **ou arquivada** |
| 404 | `Transação não encontrada.`, `Poupança não encontrada.`, `Empréstimo não encontrado.`, `Categoria não encontrada.` | Id inexistente |
| 409 | `close_already_exists` | Mês já fechado |
| 409 | `Esta chave de operação já foi usada com dados diferentes.` | `Idempotency-Key` reutilizada com outro corpo |
| 409 | `A poupança não tem saldo suficiente para esse movimento.` | `release`/`spend` acima do saldo da poupança |
| 409 | `Já existe um registo igual.` / `Operação não permitida: o registo está associado a outros dados...` | Violação de unicidade ou de dependência |
| 503 | `... ainda não está instalado...` | Falta aplicar uma migração SQL; nada foi alterado |
| 400/404/409/500/503 | `Ocorreu um erro. Tente novamente.` + `requestId` | Erro inesperado (o estado depende da rota); decidir por estado e `code`, e indicar o `requestId` a quem mantém a app |

## 5. Contas — `/api/bank-accounts`

**GET** `?familyId=<id>[&includeArchived=1]` (membro). Só contas a que o utilizador tem acesso.

```bash
curl -s "https://<o-teu-dominio>/api/bank-accounts?familyId=<familyId>" -H "Authorization: Bearer <token>"
```

```json
{ "accounts": [ { "id": "<accountId>", "name": "Conjunta",
    "visible_user_ids": ["<userId>"], "owner_user_ids": ["<userId>"] } ],
  "family_users": [ { "id": "<memberId>", "user_id": "<userId>", "role": "owner", "name": "Rui" } ] }
```

**POST** `{ familyId, name (1–120) }` → `201 { "account": { id, name, family_id } }`. Com `balance` → `400` `O saldo das contas não é gerido pela app.`

**PATCH** `{ accountId, name?, visible_user_ids?, owner_user_ids? }` (pelo menos um campo) → `{ "account": { id, family_id, name, visible_user_ids, owner_user_ids } }`. Com `balance` → `400` `O saldo das contas não é gerido pela app.` O Agent só pode alterar os acessos se for proprietário da família; mudar o nome está ao seu alcance. Ver «O que o Agent não pode fazer».

**DELETE** `{ accountId }` → `{ "success": true }`. Impossível para o Agent (`403` sempre); só um proprietário humano da conta.

## 6. Categorias — `/api/categories`

**GET** `?familyId=<id>` → `{ "categories": [ { id, family_id, name, type: "income"|"expense"|"transfer", affects_loan, color: "#rrggbb"|null } ], "color_supported": true }` (ordenadas por nome).

**POST** `{ familyId, name (1–60), type? ("expense" por omissão), affects_loan? (false), color? ("#RRGGBB") }` → `201 { "category": {...} }`.

**PATCH** `{ categoryId, name?, type?, affects_loan?, color? }` (pelo menos um) → `{ "category": {...} }`.

**DELETE** `{ categoryId }` → `{ "success": true }` (`409` se estiver em uso).

```bash
curl -s -X POST "https://<o-teu-dominio>/api/categories" -H "Authorization: Bearer <token>" \
  -H "Content-Type: application/json" -d '{ "familyId": "<familyId>", "name": "Animais", "type": "expense" }'
```

## 7. Movimentos — `/api/transactions`

### Listar

`GET /api/transactions?familyId=<id>` (membro). Parâmetros (todos opcionais exceto `familyId`):

| Parâmetro | Tipo | Notas |
| --- | --- | --- |
| `accountId` | UUID | Só esta conta (`403` se não tiver acesso) |
| `categoryId` | UUID | |
| `memberId` / `memberIds` | UUID / lista separada por vírgulas | Filtra por membro atribuído |
| `dateFrom`, `dateTo` | `AAAA-MM-DD` | Intervalo inclusivo |
| `page` | inteiro ≥ 1 | Por omissão 1 |
| `pageSize` | 1–100 | Por omissão 50 |

Ordem: data decrescente, depois criação. Não existe pesquisa por texto nem filtro por tipo: filtrar do lado do agente.

```bash
curl -s "https://<o-teu-dominio>/api/transactions?familyId=<familyId>&dateFrom=2026-12-01&dateTo=2026-12-31&pageSize=20" \
  -H "Authorization: Bearer <token>"
```

```json
{ "transactions": [ {
    "id": "<transactionId>", "bank_account_id": "<accountId>", "assigned_to": "<memberId>",
    "amount": 21, "type": "expense", "date": "2026-12-12", "description": "Continente",
    "category_id": "<categoryId>", "category": { "id": "<categoryId>", "name": "Supermercado", "type": "expense", "affects_loan": false, "color": "#0f8b7e" },
    "bank_account": { "id": "<accountId>", "name": "Conjunta" },
    "member": { "id": "<memberId>", "name": "Rui" }, "member_ids": ["<memberId>"], "member_label": "Rui",
    "transfer_side": null, "goal_move_type": null, "goal_id": null, "paid_from_savings": false, "loan": null } ],
  "page": 1, "pageSize": 20,
  "members": [ { "id": "<memberId>", "name": "Rui" } ],
  "accounts": [ { "id": "<accountId>", "name": "Conjunta", "is_shared": true, "member_ids": ["<memberId>"] } ],
  "categories": [ { "id": "<categoryId>", "name": "Supermercado", "type": "expense", "affects_loan": false, "color": "#0f8b7e" } ],
  "loans": [ { "id": "<loanId>", "name": "Carro" } ] }
```

`type` é `income`, `expense` ou `transfer` (as transferências aparecem como duas linhas, `transfer_side` = `source`/`dest`; movimentos de poupanças têm `goal_move_type`; despesas pagas com poupanças sem poupança associada têm `paid_from_savings: true`). `amount` é sempre positivo, em euros. Com filtro por membro a paginação é feita depois de filtrar um máximo de linhas recentes.

### Criar

`POST /api/transactions` (membro com acesso à conta):

| Campo | Tipo | Notas |
| --- | --- | --- |
| `familyId` | UUID | obrigatório |
| `bank_account_id` | UUID | obrigatório; conta de origem (ativa) |
| `type` | `"expense"` \| `"income"` \| `"transfer"` | por omissão `expense` (aceita também `transfer_in`/`transfer_out`, tratados como `transfer`) |
| `amount` | número > 0 | euros, até 2 casas, máx. 1 000 000 000 |
| `to_bank_account_id` | UUID | obrigatório se `transfer`, diferente da origem |
| `category_id` | UUID \| null | |
| `loan_id` | UUID \| null | despesa numa categoria que amortiza empréstimos |
| `assigned_to` / `member_ids` | UUID / lista | opcionais; ver «sem membro» em §2 |
| `description` | texto ≤ 500 | etiquetas de sistema são removidas |
| `date` | `AAAA-MM-DD` | por omissão hoje (Lisboa) |
| `paid_from_savings` | boolean | opcional, por omissão `false`. `true` = despesa paga com poupanças, **sem** poupança associada (ex.: terreno, manutenção do carro): não conta para os fixos do mês e aparece no cartão «Pago com poupanças» do painel. Só em `type: "expense"`; `true` noutro tipo → `400` `Só as despesas podem ser marcadas como pagas com poupanças.` Para pagar **a partir de uma poupança** (desconta o `current_amount`) usar `spend` (§10.1) |

```bash
curl -s -X POST "https://<o-teu-dominio>/api/transactions" \
  -H "Authorization: Bearer <token>" -H "Content-Type: application/json" \
  -d '{ "familyId": "<familyId>", "bank_account_id": "<contaConjunta>", "type": "expense", "amount": 21,
        "category_id": "<categoryId>", "description": "Continente", "date": "2026-12-12" }'
```

Resposta `201`: `{ "transaction": { id, family_id, bank_account_id, assigned_to, amount, type, category_id, description, date, created_at, paid_from_savings } }`. Transferência: `{ transaction, transactions: [duas linhas], transfer_id }`. A base de dados atualiza internamente o saldo da conta na mesma operação atómica (não é exposto). A marca `paid_from_savings` é gravada logo a seguir, no mesmo pedido; se essa segunda escrita falhar, a resposta continua `201` (a despesa existe, **não repetir**), com `paid_from_savings: false` e `warning` a explicar: tentar de novo só a marca com `PATCH`.

```bash
# Transferência de 100 € da Conjunta para a conta da Jéssica
curl -s -X POST "https://<o-teu-dominio>/api/transactions" -H "Authorization: Bearer <token>" -H "Content-Type: application/json" \
  -d '{ "familyId": "<familyId>", "type": "transfer", "amount": 100, "bank_account_id": "<contaConjunta>", "to_bank_account_id": "<contaJessica>" }'
```

### Alterar

`PATCH /api/transactions` com `{ transactionId, ...campos }`; pelo menos um de `bank_account_id`, `to_bank_account_id`, `assigned_to`, `member_ids`, `amount`, `type`, `category_id`, `loan_id`, `description`, `date`, `paid_from_savings`. `paid_from_savings` (boolean) marca/desmarca uma despesa normal como paga com poupanças; enviado sozinho, só muda a marca (saldos intactos). `true` numa receita, transferência ou movimento de poupança → `400`; `false` é sempre aceite. Uma despesa marcada que passa a receita perde a marca. A família é a do movimento. Não é possível converter uma transferência noutro tipo (`400`). Despesas de poupanças (`spend`) podem ser editadas e eliminadas com os mesmos endpoints após instalar a migração `20261230154612_goal_spend_mutations.sql`. Resposta: igual à criação (`{ transaction }` ou com `transactions`). Despesa antiga sem membro: o servidor atribui o membro por omissão (só despesas; receitas não, e movimentos de poupanças não precisam de membro).

```bash
curl -s -X PATCH "https://<o-teu-dominio>/api/transactions" -H "Authorization: Bearer <token>" -H "Content-Type: application/json" \
  -d '{ "transactionId": "<transactionId>", "amount": 23.4, "description": "Continente (corrigido)" }'
```

### Eliminar

`DELETE /api/transactions` com `{ "transactionId": "<id>" }` → `{ "success": true }`. Reverte os efeitos do movimento (e, numa transferência, apaga as duas linhas).

### Despesas pagas a partir de um goal

`PATCH /api/transactions` aceita `amount`, `description`, `date`, `category_id`, `loan_id`, `assigned_to` e `member_ids` para uma despesa `goal_move_type = "spend"`. Mantém a identidade do goal e a sua conta; não permite converter o movimento em receita/transferência nem mudar para outra conta. A diferença entre o montante antigo e o novo é aplicada à poupança e à conta numa única transação. Não permite gastar mais do que o disponível, incluindo a reposição do montante antigo.

`DELETE /api/transactions` devolve o montante à poupança e à conta e elimina a despesa, mantendo um registo de auditoria interno. Uma repetição depois de a linha ser eliminada devolve `404`, sem voltar a creditar saldos. As edições concorrentes usam uma comparação do registo lido e devolvem `409` se tiver mudado.

Quando existe um empréstimo ligado por `loan_id`/metadados, é reposta a redução **realmente aplicada** registada no journal; a nova redução é recalculada para a categoria/empréstimo escolhido. Isto respeita o limite de dívida zero, mesmo que o pagamento original excedesse a dívida. Nunca inferir um empréstimo a partir da descrição. Despesas antigas ligadas a empréstimos sem journal suficiente são recusadas com `409`, para evitar uma reposição incorreta.

O utilizador do agente precisa das permissões habituais de membro/acesso à conta. Estas alterações usam o RPC interno `mutate_goal_spend_v1`, reservado ao servidor. Não é preciso mudar os pedidos HTTP dos clientes existentes. A categoria e os membros são validados na família; utilizadores `system` não podem ser atribuídos à despesa.

### Exportar CSV

`GET /api/transactions/export?familyId=<id>&from=AAAA-MM-DD&to=AAAA-MM-DD[&account_id=<id>]`. Máximo 366 dias e 20 000 linhas (`400` acima disso). Resposta `text/csv; charset=utf-8` com `Content-Disposition: attachment`.

```bash
curl -s -o movimentos.csv "https://<o-teu-dominio>/api/transactions/export?familyId=<familyId>&from=2026-01-01&to=2026-12-31" -H "Authorization: Bearer <token>"
```

### Importar

`POST /api/transactions/import` com `{ familyId, bank_account_id, dryRun?: boolean, rows: [ { row, date, description?, amount, type: "income"|"expense", category_id?, skip? } ] }` (1 a 500 linhas; cada linha é validada à parte e uma inválida não aborta as outras).

- `dryRun: true` → `200 { "rows": [ { "row": 2, "duplicate": false } ], "failed": [ { "row": 3, "reason": "..." } ] }` (não cria nada).
- sem `dryRun` → `201 { "created": 10, "skipped": 1, "failed": [ { "row": 4, "reason": "..." } ] }`.

## 8. Painel — `/api/dashboard`

`GET /api/dashboard?familyId=<id>[&month=AAAA-MM-01][&scope=<accountId>|all]` (membro). Conta só contas ativas a que o utilizador tem acesso. `scope` por omissão é a conta Conjunta; `all` agrega. `?analysis=year` devolve só `{ analysis }` por ano civil. A resposta traz `period: "month"`. Nenhum campo traz saldos de contas.

Campos principais (valores em **cêntimos**):

- **Pago com poupanças** = despesas `spend` de uma poupança (§10.1) **ou** despesas com `paid_from_savings: true` (§7). Não contam para os fixos do mês.
- `summary.spentCents`, `summary.fixedCents`, `summary.availableCents`: o gasto **contra os fixos** do mês. O pago com poupanças **não** conta aqui, nem em `byCategory`, `perAccount`, `lastSixMonths` ou `analysis.points[].spend`;
- `summary.byCategory[]`: `{ categoryId, name, color, cents, share }`, só o gasto dos fixos; `share` = percentagem inteira 0–100 sobre `spentCents` (a soma dá 100). Cartão «Por categoria»;
- `summary.savingsPaidCents`: total pago com poupanças no mês, no `scope` pedido (0 se nada);
- `summary.savingsByCategory[]`: `{ categoryId, name, color, cents, share }` do pago com poupanças; `share` sobre `savingsPaidCents` (a soma dá 100; vazio se nada). Cartão «Pago com poupanças» (só aparece com valor > 0). A mesma categoria pode aparecer nas duas listas (ex.: parte da manutenção do carro paga dos fixos e parte da poupança);
- `summary.incomeByMember[]`, `summary.perAccount[]`;
- `accounts[]` (`accountId`, `name`, `ownerMemberId`, `fixedCents`, `hasRule`, `color`; sem saldos; `fixedCents`/`hasRule` = valor fixo em vigor no mês pedido, ou, na vista anual, no mês corrente do ano corrente ou em dezembro de outro ano), `lastSixMonths[].fixedCents` = valor fixo em vigor em cada mês (pode mudar de mês para mês), `pendingRecurring { paidCount, totalCents, items[] }`, `savings { totalCents, goals[] }`, `lastSixMonths`, `analysis`;
- `monthEvents[]` e `monthEventsTotalCents`: eventos anuais da família (`monthly_close_events`) no mês pedido, `{ id, name, day (1–31 ou null), amount (euros), amountCents, past }`, por dia (sem dia no fim). `past` = `day` anterior a hoje (Europe/Lisbon) no mês corrente; todos `true` em meses passados, nenhum em meses futuros (sem dia nunca é `past` no mês corrente). Na vista anual ambos são `null`. Cartão «Eventos do mês» (separadores Conjunta e Todas);
- listas de apoio: `members`, `categories`, `loans`, `wizardAccounts`, `category_usage`.

```bash
curl -s "https://<o-teu-dominio>/api/dashboard?familyId=<familyId>&month=2026-12-01" -H "Authorization: Bearer <token>"
```

```json
{ "month": "2026-12-01", "scope": "<contaConjunta>",
  "summary": { "spentCents": 84500, "fixedCents": 65000, "availableCents": -19500, "savingsPaidCents": 84500,
    "byCategory": [ { "categoryId": "<id>", "name": "Supermercado", "color": "#0f8b7e", "cents": 43940, "share": 52 } ],
    "savingsByCategory": [ { "categoryId": "<id>", "name": "Terreno 🏡", "color": null, "cents": 60000, "share": 71 },
                           { "categoryId": "<id>", "name": "Seguro automóvel", "color": null, "cents": 24500, "share": 29 } ] } }
```

### 8.1 Vista anual (`period=year`)

`GET /api/dashboard?familyId=<id>&period=year[&year=AAAA][&scope=<accountId>|all]` → o mesmo painel para o ano civil (por omissão, o ano corrente em Europe/Lisbon; `year` inválido → `400` `Ano inválido (use AAAA).`). Sem `period`, o painel continua a ser o do mês (compatível com o que já existia).

- `period: "year"`, `year: "2026"`, `month: "2026-01-01"` (janeiro do ano).
- `summary`: as mesmas regras do mês aplicadas aos 12 meses. `spentCents` = gasto contra os fixos com data no ano (o pago com poupanças fica de fora); `fixedCents` = soma dos valores fixos em vigor em cada um dos 12 meses (são por mês, SQL 33); `availableCents` = `fixedCents − spentCents`; `byCategory[]` e `savingsByCategory[]` do ano (`share` inteiro 0–100, soma 100); `savingsPaidCents` do ano; `incomeByMember[]` = rendimentos com mês de referência no ano (sem `reference_month`, conta o mês da data; a partir do dia 20, o mês seguinte); `perAccount[]` (só com `scope=all`) com `fixedCents` = soma dos 12 meses de cada conta.
- `months[]`: os 12 meses do ano, `{ month, spentCents, fixedCents }` (gasto contra os fixos de cada mês e o valor fixo em vigor nesse mês). Substitui `lastSixMonths`, que não vem na vista anual.
- `pendingRecurring: null` (as recorrentes por pagar só fazem sentido no mês corrente).
- `analysis`: `{ granularity: "month", points }` com os 12 meses do ano.
- `savings`, `accounts` e as listas de apoio: iguais às do mês (as poupanças são sempre o valor atual).

```bash
curl -s "https://<o-teu-dominio>/api/dashboard?familyId=<familyId>&period=year&year=2026&scope=all" -H "Authorization: Bearer <token>"
```

```json
{ "period": "year", "year": "2026", "month": "2026-01-01", "scope": "all",
  "summary": { "spentCents": 688663, "fixedCents": 1140000, "availableCents": 451337, "savingsPaidCents": 651000,
    "byCategory": [ { "categoryId": "<id>", "name": "Supermercado", "color": "#e08418", "cents": 248976, "share": 36 } ],
    "savingsByCategory": [ { "categoryId": "<id>", "name": "Terreno 🏡", "color": null, "cents": 360000, "share": 55 } ],
    "incomeByMember": [ { "memberId": "<rui>", "name": "Rui", "salaryCents": 1927452, "allowanceCents": 171120, "otherCents": 0 } ],
    "perAccount": [ { "accountId": "<conj>", "name": "Conjunta", "fixedCents": 780000, "spentCents": 592250, "availableCents": 187750 } ] },
  "pendingRecurring": null,
  "months": [ { "month": "2026-01-01", "spentCents": 45900, "fixedCents": 95000 }, "…" ] }
```

## 9. Orçamentos — `/api/budgets`

- `GET ?familyId=<id>[&month=AAAA-MM]` (membro) → `{ month, from, to, can_edit, budgets: [ { id, category_id, monthly_amount } ], spend }` (euros).
- `PUT { familyId, category_id, monthly_amount }` (dono; só categorias de despesa) → `{ budget }`.
- `DELETE { familyId, category_id }` (dono) → `{ "success": true }`.
- `503` se os orçamentos ainda não estiverem instalados.

## 10. Poupanças — `/api/goals`

**GET** `?familyId=<id>[&goalId=<id>]` → `{ "goals": [ { id, name, target_amount, current_amount, deadline: "AAAA-MM-DD"|null, bank_account_id, is_annual, annual_since: "AAAA-MM-DD"|null } ] }` (ou `{ goal }` com `goalId`; `404` se não existir). Valores em euros.

**POST** `{ familyId, bank_account_id (ou accountId), name (1–120), target_amount (>0), current_amount? (≥0, 0), deadline? }` → `201 { goal }`.

**PATCH — detalhes** `{ goalId, name?, target_amount?, current_amount?, deadline? (null apaga), bank_account_id? }` → `{ goal }`. Alterar `current_amount` diretamente **não** cria movimentos nem mexe em saldos: para guardar ou retirar dinheiro usar os movimentos abaixo.

**PATCH — movimentos** (nunca misturar com detalhes: `400`):

| Campo | Notas |
| --- | --- |
| `goalId` | obrigatório |
| `movement_type` | `allocate` (reservar da conta para a poupança), `release` (libertar de volta à conta), `spend` (gastar da poupança, cria despesa) |
| `movement_amount` | euros > 0 |
| `movement_date` | `AAAA-MM-DD`, por omissão hoje |
| `movement_description`, `movement_category_id`, `movement_loan_id`, `movement_assigned_to` | opcionais (a categoria/membro aplicam-se sobretudo a `spend`) |
| cabeçalho `Idempotency-Key` | **obrigatório**: UUID v4 novo por operação (alternativa: `operation_id` no corpo) |

Repetir exatamente o mesmo pedido com a mesma chave não duplica: devolve `replayed: true`. A mesma chave com dados diferentes dá `409`. Gerar sempre um UUID novo para cada movimento novo e reutilizá-lo apenas em tentativas da mesma operação.

```bash
curl -s -X PATCH "https://<o-teu-dominio>/api/goals" \
  -H "Authorization: Bearer <token>" -H "Content-Type: application/json" \
  -H "Idempotency-Key: 6f1c2f0e-8f55-4a53-9c1e-3c1f0a9d7b21" \
  -d '{ "goalId": "<goalId>", "movement_type": "allocate", "movement_amount": 100, "movement_description": "Poupança de dezembro" }'
# { "goal": { "id": "<goalId>", "name": "Fundo de Emergência", "target_amount": 5000, "current_amount": 600, ... }, "replayed": false }
```

Erros específicos: `409` saldo insuficiente na poupança, `404` poupança ou registo associado inexistente, `503` movimentos seguros não instalados (nada alterado).

**DELETE** `{ goalId }` → `{ "success": true }`.

### 10.1 Pagar com a poupança (`spend`)

Para pagar uma despesa com o dinheiro já poupado (ex.: seguro anual do carro, IUC), sem estragar o valor fixo mensal (ex.: os 650 € da Conjunta). Faz, numa só operação atómica:

- cria uma **despesa** (`type: "expense"`) na conta da poupança, ligada à poupança (`goal_id`, `goal_move_type: "spend"`);
- desconta o valor do saldo da poupança (`current_amount`) e do saldo da conta;
- se a categoria afetar um empréstimo, desconta também o empréstimo indicado.

A conta é sempre a da própria poupança (`bank_account_id` da poupança); não se escolhe outra.

**Pedido** — `PATCH /api/goals`, cabeçalhos `Authorization: Bearer <token>`, `Content-Type: application/json` e `Idempotency-Key: <UUID v4 novo>`:

| Campo | Obrigatório | Notas |
| --- | --- | --- |
| `goalId` | sim | id da poupança (de `GET /api/goals`) |
| `movement_type` | sim | `"spend"` |
| `movement_amount` | sim | **euros** (número, ponto decimal), > 0 e ≤ `current_amount` da poupança |
| `movement_date` | não | `AAAA-MM-DD`; por omissão hoje. É a data da despesa (conta no mês dessa data) |
| `movement_category_id` | recomendado | categoria de **despesa** (`GET /api/categories`, `type: "expense"`). Sem categoria aparece como «Despesa da poupança» |
| `movement_loan_id` | só se a categoria tiver `affects_loan: true` | id do empréstimo; sem ele: `400` |
| `movement_description` | não | texto livre, ex. `"Seguro anual Audi"` |
| `movement_assigned_to` | não | membro (id de `family_members`); normalmente omitir |

```bash
curl -s -X PATCH "https://<o-teu-dominio>/api/goals" \
  -H "Authorization: Bearer <token>" -H "Content-Type: application/json" \
  -H "Idempotency-Key: 0b7d6c2e-5a1f-4c3e-9d8b-2f6a1e4c7b90" \
  -d '{ "goalId": "<goalId>", "movement_type": "spend", "movement_amount": 245,
        "movement_date": "2026-12-16", "movement_category_id": "<categoriaSeguro>",
        "movement_description": "Seguro anual Audi" }'
```

Resposta `200` (euros):

```json
{ "goal": { "id": "<goalId>", "name": "Seguro Audi", "target_amount": 245, "current_amount": 0,
    "deadline": "2026-12-31", "bank_account_id": "<contaConjunta>", "is_annual": true, "annual_since": "2026-01-01" },
  "replayed": false }
```

Repetir o mesmo pedido com a mesma chave (ex.: depois de um erro de rede) devolve `replayed: true` sem duplicar. Uma operação nova precisa sempre de uma chave nova.

**Erros**

| Estado | Mensagem | Quando / o que fazer |
| --- | --- | --- |
| 400 | `É necessária uma chave Idempotency-Key UUID v4 para movimentos financeiros.` | Falta o cabeçalho ou não é UUID v4 |
| 400 | `O montante do movimento tem de ser superior a zero.` | `movement_amount` ≤ 0 ou inválido |
| 400 | `Os dados do movimento são inválidos...` | Ex.: categoria de empréstimo sem `movement_loan_id` |
| 400 | `Não combine um movimento financeiro com alterações aos detalhes da poupança.` | Corpo com `name`, `target_amount`, etc. |
| 403 | `Não tem acesso à conta desta poupança.` | Conta escondida ao utilizador |
| 404 | `Poupança não encontrada.` / `A poupança ou um dos registos associados já não existe.` | `goalId`, categoria ou empréstimo inexistentes |
| 404 | `Conta não encontrada.` | A conta da poupança está **arquivada**: nada foi alterado |
| 409 | `A poupança não tem saldo suficiente para esse movimento.` | `movement_amount` > `current_amount`. Dizer ao utilizador o saldo disponível; não repetir com outro valor sem confirmação |
| 409 | `Esta chave de operação já foi usada com dados diferentes.` | Chave reutilizada com outro corpo: gerar uma nova |

**Como aparece no painel** (`GET /api/dashboard`): a despesa **não conta** para `spentCents`/`availableCents` (o anel e o «Disponível» dos 650 € ficam iguais), nem para `perAccount`, «gasto vs fixos» dos 6 meses ou «Gastos por conta» da análise. Aparece no cartão «Pago com poupanças» (`summary.savingsPaidCents` e `summary.savingsByCategory`), nunca em «Por categoria». Na lista de movimentos aparece como despesa normal da conta.

**Poupanças anuais** (`is_annual: true`): uma despesa `spend` com data igual ou posterior a `annual_since`, feita nos 12 meses até ao prazo, conta como o pagamento desse ano. O `PATCH` não altera o `deadline`; é o fecho mensal seguinte que o avança um ano e recalcula a reserva mensal: o ciclo recomeça para o próximo ano.

**Receita Telegram — «Paguei o seguro do Audi 245€ da poupança»**

1. `GET /api/goals?familyId=<familyId>` e escolher a poupança cujo `name` contém «Audi» ou «seguro» (sem distinguir maiúsculas nem acentos). Se houver mais do que uma, ou nenhuma, perguntar qual.
2. Verificar `current_amount ≥ 245`; se não, responder «A poupança X só tem Y € disponíveis» e parar.
3. `GET /api/categories?familyId=<familyId>` e escolher a categoria de despesa mais próxima (ex.: «Seguro automóvel», «Carro»). Não inventar categorias.
4. Gerar um UUID v4 novo e enviar `PATCH /api/goals` com `movement_type: "spend"`, `movement_amount: 245`, `movement_category_id`, `movement_description: "Seguro Audi"` e `movement_date` = hoje (Europe/Lisbon) ou a data dita.
5. Se a ligação falhar sem resposta, repetir **com a mesma chave** e o mesmo corpo.
6. Responder: «Registado: 245 € pagos com a poupança Seguro Audi (fica com 0 €). Não conta para os 650 € do mês.»

## 11. Empréstimos — `/api/loans` e `/api/loan-payments`

**GET `/api/loans?familyId=<id>`** → `{ "loans": [ { id, family_id, name, total_amount, remaining_amount, monthly_payment, account_id } ], "payments": [ { id, loan_id, amount, paid_at } ] }` (euros; só empréstimos de contas acessíveis).

**POST `/api/loans`** `{ familyId, bank_account_id (ou account_id), name (1–120), total_amount (>0), monthly_payment? (≥0), remaining_amount? (≥0, ≤ total; por omissão = total) }` → `201 { loan }`.

**PATCH `/api/loans`** `{ loanId, name?, total_amount?, remaining_amount?, monthly_payment?, bank_account_id? }` (pelo menos um; `remaining_amount` ≤ `total_amount`) → `{ loan }`.

**DELETE `/api/loans`** `{ loanId }` → `{ "success": true }`.

**POST `/api/loan-payments`** `{ loanId, amount (>0, ≤ valor em falta), paidAt? (AAAA-MM-DD, hoje), bank_account_id? (se indicado, cria a despesa e mexe no saldo), category_id?, description? }` → `201 { "payment": { id, loan_id, amount, paid_at, ... } }`. O valor em falta desce atomicamente.

**DELETE `/api/loan-payments`** `{ paymentId }` → `{ "success": true }` (repõe o valor em falta e anula a despesa associada).

```bash
curl -s -X POST "https://<o-teu-dominio>/api/loan-payments" -H "Authorization: Bearer <token>" -H "Content-Type: application/json" \
  -d '{ "loanId": "<loanId>", "amount": 350, "paidAt": "2026-12-05", "bank_account_id": "<contaConjunta>" }'
```

## 12. Transações recorrentes — `/api/recurring-transactions`

**GET** `?familyId=<id>` → `{ "recurring": [ { id, bank_account_id, assigned_to, amount, category_id, frequency, next_execution_date, description, account_name, category_name, ... } ], "members": [...], "accounts": [...], "categories": [...] }`. Só leitura (não gera movimentos).

**POST (criar)** `{ familyId, bank_account_id, amount (>0), category_id?, assigned_to? / member_ids?, frequency?, next_execution_date? (hoje), end_date?, description? }`.

- `frequency` (sem distinguir maiúsculas, espaços nas pontas ignorados): `every:<n>:<unidade>` ou `every <n> <unidade>` (com espaços), com `<unidade>` = `day`, `days`, `week`, `weeks`, `month`, `months`, `year` ou `years`, e `<n>` com 1 a 4 algarismos (até 9999); `0` é aceite mas tratado como `1`. Também `daily` (= `every:1:day`), `weekly`, `monthly`, `quarterly` (= `every:3:month`) e `yearly`. Omitido, `null` ou `""` = `every:1:month`. Qualquer outro valor devolve `400` `Frequência inválida.`. É guardada na forma canónica `every:<n>:<unidade singular>`.
- `end_date` é validado (não anterior ao início) mas ainda não é guardado.
- Despesas sem membro recebem o membro por omissão. As ocorrências já vencidas (início hoje ou no passado) são geradas logo.
- Resposta `201 { "recurring": {...}, "backfilled_occurrences": 1 }`.

**POST (recalcular)** `{ "action": "recalculate", "familyId": "<id>" }` → `{ "success": true, "inserted_occurrences": 2, "errors": [] }`: gera as ocorrências em atraso (também corre sozinho todos os dias).

**PATCH** `{ recurringId, ...mesmos campos opcionais (amount, frequency, next_execution_date, category_id, bank_account_id, assigned_to, member_ids, description) }` → `{ "recurring": {...} }`. Não aplica membro por omissão: se a recorrente não tiver membro e o pedido não indicar nenhum, `400`.

**DELETE** `{ recurringId }` → `{ "success": true }` (os movimentos já criados ficam).

```bash
curl -s -X POST "https://<o-teu-dominio>/api/recurring-transactions" -H "Authorization: Bearer <token>" -H "Content-Type: application/json" \
  -d '{ "familyId": "<familyId>", "bank_account_id": "<contaConjunta>", "amount": 45.9, "category_id": "<categoryId>",
        "frequency": "every:1:month", "next_execution_date": "2027-01-05", "description": "Internet" }'
```

## 13. Famílias e membros (leitura)

- `GET /api/families` → `{ "families": [ { id, name, role } ] }`.
- `GET /api/family-members?familyId=<id>` → `{ "members": [ { id, family_id, user_id, name, role: "owner"|"member", kind: "human"|"system", email, is_api_user } ] }`. Usar `id` como `assigned_to`; o utilizador Agent aparece com `kind: "system"` e não conta como pessoa nos relatórios.

## 14. Fecho mensal

O fecho de um mês cria as receitas de cada pessoa nas contas pessoais, transfere o excedente para a Conjunta e distribui-o pelas poupanças segundo as regras. As contas **Conjunta**, **Rui** e **Jéssica** são as que entram nas regras. Os valores dos pedidos são em euros e os dos planos em cêntimos. Fluxo seguro do agente: `GET` (ver se o mês já está fechado) → `POST ?preview=1` → mostrar o plano e os `deficitCents` → confirmar com o utilizador → `POST`.

### Ver a proposta do mês

Usa os rendimentos do último fecho confirmado (ou valores a zero, se ainda não houver fecho).

```bash
curl -s "https://<o-teu-dominio>/api/monthly-close?familyId=<familyId>&month=2026-12-01" \
  -H "Authorization: Bearer <token>"
```

Resposta: `{ input, plan, existingClose, closedPlan }`. Se `existingClose` não for `null`, o mês já está fechado e `closedPlan` traz as linhas do fecho confirmado (`lines` com `label`, `kind`, `ruleCents`, `finalCents` e ids de membro, categoria, contas e poupança, em cêntimos, mais `totalIncomeCents`); caso contrário é `null`.

### Pré-visualizar com rendimentos concretos

```bash
curl -s -X POST "https://<o-teu-dominio>/api/monthly-close?preview=1" \
  -H "Authorization: Bearer <token>" \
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

### Confirmar o fecho

O corpo é o mesmo da pré-visualização, sem `?preview=1`. O servidor recalcula sempre o plano e não aceita linhas enviadas pelo cliente.

```bash
curl -s -X POST "https://<o-teu-dominio>/api/monthly-close" \
  -H "Authorization: Bearer <token>" \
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

### Anular um fecho

```bash
curl -s -X POST "https://<o-teu-dominio>/api/monthly-close/<closeId>/void" \
  -H "Authorization: Bearer <token>" \
  -H "Content-Type: application/json" \
  -d '{ "familyId": "<familyId>" }'
```

Resposta: `{ "success": true }`. Se algum movimento criado pelo fecho tiver sido editado ou eliminado entretanto, a resposta é `409` e nada é revertido.

### Ler e alterar eventos e regras

```bash
curl -s "https://<o-teu-dominio>/api/monthly-close/events?familyId=<familyId>" \
  -H "Authorization: Bearer <token>"

curl -s "https://<o-teu-dominio>/api/monthly-close/rules?familyId=<familyId>[&month=2026-12-01]" \
  -H "Authorization: Bearer <token>"
```

As regras trazem `month` e, por conta, `fixedAmount` (o valor fixo **em vigor no mês** pedido com `month=AAAA-MM-01`; por omissão, o mês corrente; `null` = sem valor fixo nesse mês) e `history: [{ effectiveFrom, fixedAmount }]` (todas as alterações, da mais antiga para a mais recente). Os valores fixos das contas são **por mês** (SQL 33): o valor de um mês é o da alteração com o maior `effectiveFrom` ≤ esse mês. Mudar o valor a partir de um mês não altera os meses anteriores; os fechos já confirmados guardam os seus montantes e não mudam. `effectiveFrom = "1970-01-01"` é o valor que já existia antes desta mudança («desde o início»).

Os eventos são `{ id, name, month, day, amount }`. Criar, alterar e eliminar eventos (`POST`, `PATCH`, `DELETE` em `/api/monthly-close/events`) e alterar as regras (`PUT /api/monthly-close/rules`) é reservado aos proprietários da família: o Agent, com o papel `member`, recebe `403` `Só os proprietários podem executar esta ação.` (ver «O que o Agent não pode fazer» para lhe dar o papel de proprietário).

**`PUT /api/monthly-close/rules`** (só dono) substitui as poupanças fixas e os destinos. Corpo (valores em euros, ≥ 0, até 2 casas decimais e 1 000 000):

```json
{
  "familyId": "<familyId>",
  "goals": [ { "goalId": "<goalId>", "fixedAmount": 100 } ],
  "remainderGoalId": "<goalId>",
  "eventsGoalId": "<goalId>"
}
```

- Os valores fixos das **contas já não se alteram aqui**: um `accounts` não vazio dá `400` `Os valores fixos das contas alteram-se por mês em /api/monthly-close/rules/fixed (POST), não no PUT das regras.` (`accounts: []` ou omitido é aceite e ignorado).
- `goals` (máx. 200): lista, possivelmente vazia, sem poupanças repetidas (`400` `Poupança repetida nas regras.`).
- `remainderGoalId` (UUID, obrigatório): poupança que recebe o que sobrar. `eventsGoalId` (UUID ou `null`, obrigatório no corpo): poupança que recebe a reserva dos eventos anuais.
- Resposta: `{ "success": true }`.

**`POST /api/monthly-close/rules/fixed`** (só dono) altera o valor fixo de uma conta a partir de um mês, ou só nesse mês:

```json
{ "familyId": "<familyId>", "accountId": "<accountId>", "amount": 800, "fromMonth": "2026-12-01", "onlyThisMonth": true }
```

- `amount` em euros (≥ 0, até 2 casas decimais); `fromMonth` = `AAAA-MM-01`; `onlyThisMonth` (opcional, `false` por omissão).
- Sem `onlyThisMonth`: o valor vale de `fromMonth` em diante (as alterações posteriores já marcadas mantêm-se). Com `onlyThisMonth: true`: vale só em `fromMonth` e, no mês seguinte, volta o valor que estava em vigor (se esse mês ainda não tiver uma alteração própria). Uma conta sem valor fixo nesse mês não aceita `onlyThisMonth` (`400`).
- Alterações que ficam iguais ao valor anterior são removidas (não mudam nada).
- Exemplo: 650 € até agora, `{ amount: 800, fromMonth: "2026-12-01", onlyThisMonth: true }` e depois `{ amount: 700, fromMonth: "2027-01-01" }` → «650 € até nov 2026», «800 € em dez 2026», «700 € a partir de jan 2027».
- Resposta: `{ "success": true, "history": [{ "effectiveFrom": "1970-01-01", "fixedAmount": 650 }, …] }`.

**`DELETE /api/monthly-close/rules/fixed`** (só dono) elimina uma alteração: `{ "familyId", "accountId", "effectiveFrom": "AAAA-MM-01" }`. Os meses passam a usar a alteração anterior. A única alteração de uma conta não pode ser eliminada (`400`); uma alteração que não existe dá `400`. Resposta: `{ "success": true, "history": […] }`.

## 15. Subsídios de alimentação e cartão a receber (SQL 34)

O salário e o subsídio têm destinos independentes. Para este agregado, o subsídio do Rui entra normalmente na conjunta; a totalidade do subsídio da Jéssica fica **por receber** num goal da conjunta, pertencente aos dois. A categoria de rendimento tem de se chamar `Subsídio de alimentação` (sem distinguir maiúsculas).

### Configurar pela API

1. Consultar `/api/family-members?familyId=…` e `/api/goals?familyId=…` para obter os IDs. Criar um goal normal na conjunta com `POST /api/goals` se necessário.
2. Ler `GET /api/monthly-close/rules?familyId=…`: passa também a devolver `members: [{ id, name }]` e `mealAllowanceRules`.
3. Guardar as regras completas com `PUT /api/monthly-close/rules` (proprietário), preservando os restantes destinos e regras fixas:

```json
{
  "familyId": "<família>",
  "goals": [],
  "remainderGoalId": "<fundo-de-emergência>",
  "eventsGoalId": null,
  "mealAllowanceRules": [
    { "memberId": "<rui>", "destination": "shared" },
    { "memberId": "<jéssica>", "destination": "goal", "goalId": "<goal-do-cartão-na-conjunta>" }
  ]
}
```

`goals: []` é apenas ilustrativo: enviar as regras fixas que se quer manter. Cada membro pode ter uma regra. O goal do cartão não pode ser também destino do resto, eventos ou uma regra fixa; os seus cálculos por prazo são ignorados enquanto recebe o subsídio. Pode manter um objetivo e prazo para visualização.

Omitir `mealAllowanceRules` preserva a configuração existente; `[]` remove os destinos especiais. Sem regra, o subsídio mantém o comportamento anterior na conta pessoal. Os IDs não são inferidos pelo nome nem fixados no código.

O fecho continua a usar os endpoints da secção 14. A proposta devolve a configuração em `input.mealAllowanceRules`. Um subsídio para a conjunta é uma linha `income` com `toAccountId`; para um goal é uma linha `card_credit` com `goalId`, sem crédito bancário ou poupança disponível. A totalidade do cartão não aceita overrides. `totalIncomeCents` inclui os dois tipos; a distribuição apresenta o cartão separadamente. Os fechos antigos não são reescritos.

### Consultar valores

`GET /api/goals?familyId=…[&goalId=…]` acrescenta, em euros:

| Campo | Significado |
| --- | --- |
| `current_amount` / `available_amount` | Dinheiro disponível, incluído no total dos goals e utilizável em `release`/`spend` |
| `card_pending_amount` | Valor do cartão por receber, excluído do budget e total disponível dos goals |
| `total_amount` | Disponível + por receber |
| `tracks_card` | Goal com acompanhamento de cartão |

Exemplo: entrada de 200 € no cartão e devolução de 100 € → disponível 100 €, por receber 100 €, total 200 €. Não se registam as compras da pessoa que utiliza o cartão. A devolução fica reservada no goal: não altera o saldo **livre** da conjunta nem cria novo rendimento nos relatórios.

`GET /api/goals/card-movements?familyId=<id>&goalId=<id>` → `{ "movements": […] }`, mais recentes primeiro, com `id`, `goal_id`, `kind`, `amount` (euros), `movement_date`, `description`, `close_id`, `reverses_id`, `created_at`. Tipos: `credit`, `credit_void`, `repayment`, `repayment_void`. A anulação mantém o lançamento original e acrescenta um lançamento inverso.

### Registar devolução e anular

**POST** `/api/goals/card-movements`, com autenticação habitual e cabeçalho `Idempotency-Key: <UUID v4 novo>`:

```json
{
  "familyId": "<família>",
  "goalId": "<goal-do-cartão>",
  "amount": 100,
  "date": "2027-01-05",
  "description": "Devolução do cartão"
}
```

Resposta: `{ "movementId": "<id>", "replayed": false }`. Consultar o goal para obter os totais atuais. Para anular, enviar o mesmo endpoint com `reversesId: "<id-da-devolução>"`, o montante integral da devolução, a data da anulação e uma **nova** chave. Não há edição destrutiva nem anulação parcial.

Em caso de timeout, repetir o mesmo corpo com a **mesma chave**. Não criar uma nova chave para um pedido ainda incerto. A repetição devolve `replayed: true`; a mesma chave com outros dados dá `409`, código `idempotency_conflict`.

Montantes positivos, até 1 000 000 €, com duas casas decimais. Devoluções acima do valor por receber dão `409 insufficient_card_pending`; uma anulação sem disponível suficiente dá `409 insufficient_goal_available`; uma segunda anulação dá `409 repayment_already_voided`. Anular um fecho que retiraria mais cartão do que ainda está por receber dá `409 close_movements_changed`. Nenhuma destas falhas altera parcialmente os saldos.

Os movimentos exigem membro da família e acesso à conjunta, incluindo os utilizadores `system` segundo as regras existentes. A configuração continua reservada ao proprietário. Goals com acompanhamento de cartão mantêm a conta original e não permitem alterar diretamente `current_amount` nem eliminar o histórico; usar movimentos financeiros.

## Notas finais

- Os campos `*_cents` e `share` só aparecem no fecho mensal e no painel; tudo o resto usa euros.
- Para consultar a descrição legível de qualquer erro, usar sempre o campo `error`; para lógica, usar `code` (quando existir) e o estado HTTP.
- Em caso de dúvida sobre um endpoint, a fonte da verdade são as rotas em `src/app/api/**` e os esquemas em `src/lib/validation/*`.
