# Fecho mensal e "de quem é a despesa" — desenho

Data: 2026-12-15 · Estado: rascunho para aprovação

## 1. Intenção

A HomeFund é usada por um casal (Rui e Jéssica) para saber **quanto gastam e em quê**, sobretudo na conta da casa, e decidir quando alargar o orçamento mensal. Hoje, manter a app em dia dá demasiado trabalho:

- **Fecho mensal:** um agente externo (perfil "Marc" no Hermes, via Telegram, que usa a API da HomeFund com o membro de sistema "Agent") calcula o fecho e envia-o por email. Depois alguém passa esse relatório **à mão** para a app: rendimentos, transferências, ~8 alocações de poupança, reservas de eventos.
- **Compensações:** as despesas pessoais pagas pela conjunta (compensadas depois por transferência interna) e as compras feitas para terceiros (que devolvem mais tarde) distorcem os totais de gastos.
- **Mudança de contas:** passam a usar só o Revolut (pessoal Rui, pessoal Jéssica, conjunta e poupanças). Novo Banco, Moey e Santander deixam de ser usados; o Santander fecha no fim de dezembro de 2026.

**Objetivo:** no dia de receber, indicam só **quanto entrou**; a app propõe toda a distribuição e cria tudo com uma confirmação. As despesas continuam a ser registadas à mão (na app ou pelo agente), com uma marca simples de **a quem pertence**.

## 2. Factos do domínio (vindos do utilizador)

- **Rendimentos:** salário base e subsídio de refeição de cada um. Os dois juntam tudo ("é tudo dos dois"), por isso **não há divisão por pessoa** no fecho.
- **Exemplo de fecho (novembro 2026):** rendimentos 3 201,41 €.
  - **Valores fixos que ficam em cada conta:** conjunta 650 €, Santander Rui 52 €, Moey Rui 150 €, Moey Jéssica 150 €, mais um extra pontual de 60 € (dentista).
  - **Poupanças:** 357,41 € no total.
    - Valor fixo: Manutenção Carros 55, Férias 120 e Fundo de emergência 100,38, que absorve o arredondamento.
    - Por objetivo: Selo Audi 20,25, Seguro Audi 20,25, Seguro Moto 11,18, Selo Opel 10,59 e Seguro Opel 19,76.
  - **Reserva de eventos do mês seguinte:** 40 € (aniversário a 23/12).
  - **Sobra:** 1 742 €, que ia para o empréstimo Terreno (já terminado).
- **Regra das poupanças:** com objetivo e data-limite → o valor mensal sai do objetivo; sem objetivo → valor fixo.
- **A sobra passa a ser poupança.**
- **Despesas:** são registadas à mão por texto ("Continente 21€ 12/12") ao agente, ou na app. O agente acerta a categoria quase sempre. **Sem ligação direta ao banco** (decisão do utilizador).
- **Compras para terceiros e devoluções:** não entram nos gastos. Não é preciso saber quem deve a quem.
- **Os dois veem tudo,** incluindo os gastos pessoais.
- **O histórico atual mantém-se.**
- **Mudar de banco no futuro** não pode obrigar a refazer nada.

## 3. Metas, não-metas e anti-metas

**Metas**
1. **Fecho mensal na app:** um ecrã onde se indicam os rendimentos do mês e que apresenta a proposta (fixos por conta, poupanças, eventos, sobra). "Confirmar" cria tudo numa só operação atómica. O mesmo fecho está disponível por API para o agente.
2. **Regras editáveis:** valores fixos por conta, poupanças (fixas ou por objetivo), eventos planeados e destino da sobra. Mudar as regras não altera os fechos passados.
3. **"De quem" em cada despesa:** casa, Rui, Jéssica ou terceiros. Por omissão é o dono natural da conta.
   - As compensações internas (transferências entre contas próprias) já não contam como gasto.
   - Despesas "terceiros" e as devoluções correspondentes ficam fora dos gastos.
4. **Novas contas Revolut:** as contas antigas são arquivadas, escondidas do dia a dia mas com o histórico visível.
5. **Painel focado:** gastos por categoria e por "de quem", mês a mês, comparados com o valor fixo da casa e de cada pessoa.

**Não-metas**
- Ligação ao banco (open banking) ou importação automática.
- Dívidas entre pessoas ou contas a receber de terceiros.
- Divisão de custos entre o casal.
- Mudar a forma como o agente categoriza despesas.

**Anti-metas** (falhanço mesmo que "funcione")
- Um fecho que precisa de mais do que **escrever os rendimentos e carregar em Confirmar** num mês normal.
- Regras do fecho espalhadas entre a app e o agente, com resultados diferentes.
- Perder ou reescrever histórico ao arquivar contas ou mudar regras.
- Totais de gastos inflacionados por compensações ou por compras para terceiros.

## 4. Abordagens consideradas

| | Descrição | Prós | Contras |
|---|---|---|---|
| A. Tudo na app | Ecrã de fecho mais importação de CSV com marcação de "de quem" | Independente do agente | Abandona o Telegram, que funciona bem |
| B. Tudo no agente | O agente calcula e envia o fecho por API; regras dentro do agente | Rotina inalterada | Lógica difícil de manter e testar; depende do agente |
| **C. Híbrido (escolhida)** | **Regras e cálculo do fecho na app (uma só função, usada pelo ecrã e pela API do agente). Despesas à mão, na app ou pelo agente, com "de quem"** | Uma só fonte de verdade, testável; mantém o Telegram | Requer alterar o agente para usar o novo endpoint e o campo "de quem" |

**Escolha do utilizador: C.** A importação de CSV fica fora do plano (já existe, mas não é usada para isto).

## 5. Partes do "como" já decididas

- **Contas e "de quem" são coisas diferentes.** A conta diz onde está o dinheiro e mantém os saldos. "De quem" é uma etiqueta da despesa e alimenta as estatísticas de gastos.
- **O cálculo do fecho vive no servidor da app,** numa função pura e testada. O ecrã e a API do agente usam a mesma função.
- **Tudo é conjunto:** o fecho soma todos os rendimentos e não divide por pessoa.
- **A sobra vai para uma poupança escolhida nas regras.**
- **A stack mantém-se:** Next.js, Supabase, as funções SQL `*_v1` e o padrão de RPC já usados.

## 6. Propostas por omissão (confirmáveis; decisões minhas)

- **Valor mensal de uma poupança com objetivo:** `(objetivo − saldo atual) ÷ meses que faltam até à data-limite, incluindo o mês da data`, arredondado ao cêntimo. Pode ser alterado à mão nesse mês, sem mudar a regra.
- **Objetivo atingido:** deixa de receber. Se a data-limite já passou, aparece como aviso no fecho.
- **Arredondamento:** os cêntimos de ajuste vão para a poupança que recebe a sobra.
- **Eventos:** lista de eventos planeados (data, descrição, valor). O fecho de um mês reserva os eventos do mês seguinte numa poupança "Eventos". Quando o evento acontece, a despesa é paga dessa poupança, com o movimento "spend" que já existe.
- **Extras pontuais** (ex.: dentista 60 €) somam-se a um destino só nesse fecho, sem mudar a regra.
- **Rendimentos:** uma linha por tipo e por pessoa (base e subsídio do Rui e da Jéssica), com o valor do mês anterior preenchido por omissão.
- **"De quem" por omissão:** a conjunta é da casa, uma conta pessoal é da pessoa. Na app aparece um seletor de um toque. O agente passa a aceitar "pessoal Rui", "casa" ou "para terceiros".
- **Saldo insuficiente:** se os rendimentos não chegam para todos os destinos, o fecho mostra o défice e não confirma até se ajustar à mão. A ordem de prioridade fica para a construção.
- **Fecho repetido:** só há um fecho por mês. Voltar a confirmar mostra o fecho existente; corrigi-lo é anular e refazer.
- **Contas antigas** (Novo Banco, Moey, Moey Jé, Santander): ficam "arquivadas", com histórico e totais visíveis, mas não aparecem nos seletores. As 4 contas Revolut são criadas como contas novas, a partir do saldo real do dia em que começam a ser usadas.

### Respostas do utilizador após a revisão

- **Fluxo do dinheiro:** os ordenados caem nas contas pessoais, mas para o utilizador isso não interessa. Cada um fica com o seu valor fixo e **o resto pertence à conjunta**. O fecho pede só os valores recebidos. A app cria por si os movimentos que mantêm os saldos certos, sem os mostrar como passos ao utilizador:
  1. rendimento na conta pessoal de cada um;
  2. transferência do excedente acima do fixo para a conjunta;
  3. transferência da conjunta para a conta de poupança de tudo o que está acima do fixo da conjunta;
  4. alocação desse valor pelas poupanças.
- **As poupanças estão todas juntas no Revolut:** há uma só conta de poupança e as várias poupanças (goals) vivem dentro dela, como hoje.
- **Os selos e seguros repetem-se todos os anos.** Quando a despesa é paga (movimento "spend" dessa poupança) ou a data-limite passa, a poupança recomeça com o mesmo objetivo e a data-limite avança um ano. Isto vale para as poupanças marcadas como "anuais" nas regras.

### Decisões tomadas após a revisão (minhas; confirmáveis)

- **"Eventos" e a poupança da sobra são poupanças (goals) normais.** Usam o modelo atual e os movimentos allocate/spend de `apply_goal_movement_v1`. A sobra vai sempre toda para a poupança escolhida, mesmo que seja grande.
- **Na pré-visualização, qualquer linha pode ser alterada** só para esse mês. As regras não mudam. O total tem de bater com os rendimentos antes de confirmar.
- **Saldo para o cálculo por objetivo:** é o saldo da poupança antes da alocação deste mês.
- **Fechos guardados:** começam vazios a partir do primeiro fecho feito na app. O histórico anterior não é convertido nem alterado.
- **Anular um fecho está incluído na v1.** Cada movimento criado guarda a ligação ao fecho. Anular reverte tudo atomicamente. Fica bloqueado se algum desses movimentos tiver sido editado ou apagado entretanto.
- **API do agente:** "de quem" é um campo novo e opcional. Sem ele, assume-se o dono da conta, por isso o agente atual continua a funcionar até ser atualizado.
- **Devoluções de terceiros:** são uma entrada marcada "terceiros" e ficam fora dos totais de rendimentos e de gastos.
- **Passagem para o Revolut:** os saldos que passam das contas antigas são transferências entre contas próprias, que não contam como gasto. Cada conta antiga fica arquivada com saldo 0.
- **Comparação do orçamento no painel:** os gastos da casa comparam com o valor fixo da conta conjunta, e os de cada pessoa com o fixo da sua conta pessoal. Os orçamentos por categoria (SQL 25) continuam à parte.

## 7. O que fica para quem constrói

- O modelo de dados exato: tabelas de regras, eventos e fechos, e o campo "de quem" nas transações.
- O desenho do ecrã de fecho e do ecrã de regras, seguindo o estilo atual.
- O contrato da API para o agente (pré-visualizar e confirmar), autenticado como hoje.
- Que movimentos o "Confirmar" cria: transferências entre contas, alocações de poupança. Devem usar as funções atómicas existentes, e o fecho inteiro tem de ser uma única transação.
- A migração de "de quem" no histórico: preencher a partir da conta e das etiquetas de membros existentes.
- A atualização do painel para filtrar por "de quem" e excluir terceiros e compensações.
- Testes: a função de cálculo do fecho com o exemplo de novembro como caso de teste. Os valores fixos, as poupanças e os eventos têm de dar exatamente 357,41 € e 40 €, e a sobra tem de bater.
