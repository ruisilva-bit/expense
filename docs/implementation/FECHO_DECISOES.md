# Fecho mensal: decisões tomadas e pendências

Este documento regista as decisões tomadas durante a implementação do plano `docs/superpowers/plans/2026-12-15-fecho-mensal.md` e os pormenores que ficaram por fazer. Cada decisão indica o que custa se estiver errada.

## Decisões tomadas

1. **Staging sem pedir confirmação.** Os scripts 27, 28, 29 e 30 foram aplicados ao `expenses-staging` sem pedir confirmação, porque o utilizador aprovou tudo.
   - Se estiver errado: o staging é uma cópia descartável e pode ser recriado.
2. **A produção nunca foi tocada.**
3. **Cálculo do fecho:**
   - Poupanças sem valor fixo e sem data-limite não recebem nada; só a poupança que recebe a sobra fica com o resto.
   - O valor que sobra não pode ser alterado à mão.
   - Se os ajustes à mão passarem o que há disponível, a diferença conta como défice.
   - Os meses até à data-limite contam-se incluindo os dois extremos, no mínimo 1.
   - Se estiver errado: é uma pequena alteração em TypeScript.
4. **Movimentos criados pelo fecho:**
   - Ficam com a data do dia da confirmação, em Lisboa.
   - Linhas de 0 € ficam registadas, mas não criam transação.
   - Anular usa uma impressão digital de cada movimento (valor, conta, data e tipo) para saber se algum foi alterado entretanto.
5. **Rendimentos por omissão.** Sem um fecho anterior, aparecem "Salário" e "Subsídio de alimentação" de cada dono de conta pessoal, a 0 €. Só os proprietários da família podem editar regras e eventos.
6. **SQL 29 sem "Novo Banco".** Se a base de dados não tiver nenhuma conta "Novo Banco", o script só mostra um aviso e não faz nada, em vez de falhar. Isto deixa os testes e as bases de dados novas passar.
   - Se estiver errado: numa produção diferente do esperado, o script não faz nada sem dar erro. As verificações do guia de deploy apanham isso.
7. **Anular o SQL 29.**
   - Repõe o objetivo e a data-limite do Fundo de Emergência a partir da tabela de backup.
   - Recusa apagar as contas Rui e Jéssica se tiverem movimentos, empréstimos ou poupanças.
8. **Contas arquivadas.**
   - Todos os sítios que criam ou alteram movimentos recusam uma conta arquivada, com 404 "Conta não encontrada.".
   - O histórico antigo continua visível.
   - Continua a ser possível acertar o saldo de uma conta arquivada, por exemplo para a pôr a zero.
9. **Painel.**
   - Abre por omissão na conta partilhada que não está arquivada (a Conjunta).
   - Se uma conta não tiver valor fixo definido, não aparece o anel de percentagem.
   - Poupanças e "Entrou este mês" mostram a família toda em todos os separadores. Os ordenados foram movidos para a Conjunta.
10. **Poupanças anuais.** Foi criado o campo `annual_since`, preenchido com a data em que o SQL 30 foi aplicado. Um pagamento feito antes dessa data não conta como "pago neste ciclo".
    - Se estiver errado: as poupanças anuais pagas este ano antes da mudança podem precisar de um acerto manual da data-limite.
11. **Recorrências de contas arquivadas** deixam de gerar movimentos, mas não foram apagadas. No staging há 1 no Santander e 1 no Moey: decidir se se apagam ou se passam para outra conta.

## Pendências menores (não bloqueiam)

- **Base de dados:**
  - faltam índices em `owner_member_id` e em `monthly_close_lines.transaction_id`;
  - a impressão digital do anular depende do formato de datas da sessão; seria melhor usar `to_char`;
  - os bloqueios são tomados antes da verificação de família;
  - anular verifica só um dos lados de cada transferência;
  - o tipo de categoria dos rendimentos não é verificado em SQL (é verificado em TypeScript);
  - falta um teste para anular quando o dinheiro da poupança já foi gasto ou quando a alocação foi apagada.
- **Fecho e regras:**
  - as poupanças da sobra e dos eventos não são obrigadas a estar na conta partilhada (o SQL recusa no momento de confirmar);
  - rendimentos duplicados, ou de um membro sem conta pessoal, dão um erro genérico;
  - a consulta de `lastSpendDate` não tem limite;
  - o dia de um evento não é validado contra o mês;
  - um UUID em maiúsculas numa gravação das regras pode ser ignorado;
  - não há botão para repor o valor da regra depois de um ajuste à mão;
  - a pré-visualização não tem debounce;
  - a função `toCents` está duplicada.
- **Migração 29:**
  - a pesquisa de poupanças só usa `bank_account_id`;
  - a deteção das contas Rui e Jéssica devia excluir a Conjunta e as contas antigas;
  - anular devolve os ordenados às contas antigas sem verificar se ainda estão na Conjunta.
- **Painel:**
  - recorrências com etiqueta de transferência ou de alocação contam como "por pagar" e nunca como pagas;
  - a vista anual pode perder rendimentos cujo ano de referência não aparece nos períodos;
  - a vista anual lê o histórico todo;
  - a análise não se atualiza depois de criar uma transação;
  - a cor do anel em "Todas" é diferente da maquete;
  - o destaque do separador atrasa um pouco;
  - os módulos antigos do SQL 26 e de `dashboard-totals` já não são usados.
- **Geral:**
  - `.btn` tem cerca de 42 px de altura, abaixo dos 44 px recomendados;
  - não há testes de rota para os caminhos de escrita;
  - não há ecrã para marcar uma poupança como anual;
  - editar o Fundo de Emergência no ecrã de poupanças põe-lhe um objetivo de 1 €.
