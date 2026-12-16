# Fecho mensal, contas por pessoa e novo painel — desenho

Data: 2026-12-15 · Estado: final, para aprovação · Maquete do painel: https://claude.ai/artifact/UrnJXSJ96fq8NuqoqBZ8bb

## 1. Intenção

A HomeFund é usada por um casal (Rui e Jéssica) para saber **quanto gastam e em quê**, sobretudo na conta da casa, e decidir quando alargar o orçamento mensal. Manter a app em dia dá demasiado trabalho:

- **O fecho mensal é calculado fora da app.** Um agente externo ("Marc", um perfil no Hermes que fala por Telegram e usa a API da HomeFund com o membro de sistema "Agent") calcula a distribuição do dinheiro e envia-a por email. Depois alguém **passa tudo à mão para a app**: rendimentos, transferências, cerca de 8 alocações de poupança e reservas de eventos.
- **As contas pessoais deixaram de ser seguidas** porque dava demasiado trabalho.
- **As contas vão mudar.** Passam a usar só o Revolut (Rui, Jéssica e conjunta). As contas antigas (Novo Banco, Moey, Moey Jé, Santander) deixam de ser usadas.

**Objetivo:** no dia 1 de cada mês indicam só **quanto recebeu cada um**. A app propõe a distribuição e cria tudo com uma confirmação. As despesas continuam a ser registadas à mão, na app ou pelo agente. O painel mostra de relance o que lhes interessa, de forma muito visual.

## 2. Factos do domínio (vindos do utilizador)

- **Três contas, que são também os donos:** **Conjunta**, **Rui** e **Jéssica**. Não há etiqueta "de quem" separada. As contas são lógicas e não dependem do banco: mudar de banco não muda nada na app.
- **Despesas:** registam-se à mão na conta do dono. Hoje são escritas em texto ao agente ("Continente 21€ 12/12") ou na app. **Sem ligação ao banco.**
- **Não se registam:**
  - **Compensações entre vocês:** quando a Conjunta paga algo pessoal, regista-se a despesa na conta pessoal e não se regista a transferência interna que depois a compensa.
  - **Compras para terceiros e as devoluções.**
  - **Consequência aceite:** o saldo da app pode ficar uns dias diferente do banco, e não comparam saldos com frequência.
- **Rendimentos:** salário base e subsídio de refeição de cada um. Recebem em dias diferentes, no fim do mês. O **fecho faz-se no dia 1** do mês seguinte, quando os dois já receberam.
  - **O ordenado conta para o mês do fecho:** o que entrou a 27 de novembro é rendimento de dezembro.
  - **"É tudo dos dois":** não há divisão de custos entre o casal.
- **Distribuição (exemplo real, fecho de novembro de 2026):**
  - **Rendimentos:** Rui 1 606,21 + 142,60; Jéssica 1 251,00 + 201,60. Total 3 201,41 €.
  - **Valores fixos:** Conjunta 650 €; Rui e Jéssica 150 € cada (em novembro havia ainda contas antigas e um extra de dentista).
  - **Poupanças fixas:** Férias 120 €, Fundo de emergência ~100 €, Manutenção carros 55 €.
  - **Poupanças com objetivo e data-limite:** Selo Audi 20,25 €, Seguro Audi 20,25 €, Seguro Moto 11,18 €, Selo Opel 10,59 €, Seguro Opel 19,76 €. São despesas anuais: recomeçam todos os anos.
  - **Eventos:** uma lista anual (aniversários, Dia do Pai…) com valores. Em dezembro havia o aniversário a 23/12, 40 €.
  - **O que sobra vai para o Fundo de Emergência.** Ia para o empréstimo Terreno, que terminou.
- **Regras que mudam:** os valores fixos das contas e os valores das poupanças fixas. As poupanças com objetivo ajustam-se mudando o objetivo na própria poupança.
- **As poupanças estão todas juntas,** num só sítio. Na app vivem dentro da Conjunta, como hoje.
- **Histórico:**
  - **Só fica o histórico da Conjunta,** que é o do Novo Banco, com despesas, entradas e poupanças.
  - **As outras contas antigas são esquecidas,** exceto 8 registos de ordenado de abril a junho de 2026 que lá foram registados.
- **O que veem primeiro no painel, por esta ordem:**
  1. quanto gastaram este mês;
  2. por categoria;
  3. que recorrentes faltam pagar;
  4. quanto ainda têm disponível (= valor fixo − gasto);
  5. o total das poupanças;
  6. quanto entrou este mês.
- **A Jéssica é muito visual:** gráficos modernos e barras de progresso.
- **Não há orçamentos por categoria.** O orçamento é o valor fixo total de cada conta.

## 3. Metas, não-metas e anti-metas

**Metas**
1. **Fecho mensal na app:**
   - escrevem os rendimentos, já preenchidos com os do mês anterior;
   - a app mostra a proposta e "Confirmar" cria tudo numa só transação;
   - está disponível por API para o agente, com o mesmo cálculo.
2. **Ecrã de Regras** com os valores fixos das contas, os valores das poupanças fixas, a lista de eventos e a poupança que recebe a sobra. Mudar as regras não altera fechos passados.
3. **Contas Conjunta, Rui e Jéssica,** com a migração do histórico descrita em §6.
4. **Poupanças anuais** que recomeçam sozinhas.
5. **Painel novo** segundo a maquete, com uma secção de análise por mês e por ano: gastos e rendimentos por pessoa.
6. **Rendimentos atribuídos ao "mês do fecho"**, no fecho e no histórico.

**Não-metas**
- Ligação ou importação automática do banco. A importação de CSV que já existe fica, mas não faz parte deste trabalho.
- Dívidas e devoluções de terceiros; divisão de custos entre o casal.
- Orçamentos por categoria. A UI de T602/T603 sai dos ecrãs; a tabela `category_budgets` fica, sem uso.
- Um ecrã "Rendimentos" separado. Os rendimentos entram no painel.
- Alterar como o agente categoriza despesas.

**Anti-metas** (falhanço mesmo que "funcione")
- Um fecho normal que precise de mais do que confirmar ou ajustar os rendimentos e carregar em Confirmar.
- Regras do fecho calculadas em dois sítios (app e agente) com resultados diferentes.
- Perder histórico da Conjunta, ou baralhar meses nos rendimentos.
- Um painel denso em números: tem de se ler em segundos e ser visual.

## 4. Abordagens consideradas

| | Descrição | Prós | Contras |
|---|---|---|---|
| A. Tudo na app | Ecrã de fecho e importação de CSV | Independente do agente | Abandona o Telegram, que funciona bem |
| B. Tudo no agente | O agente calcula e envia o fecho por API | Rotina inalterada | A lógica fica dentro do agente, difícil de manter e testar |
| **C. Híbrido (escolhida)** | **Regras e cálculo do fecho na app (uma só função, usada pelo ecrã e pela API). As despesas à mão, na app ou pelo agente** | Uma só fonte de verdade, testável; mantém o Telegram | É preciso atualizar o agente para usar o fecho da app |

## 5. O fecho mensal

**Quando:** um por mês, normalmente no dia 1 do mês M, depois de os dois receberem. O mês M é escolhido no ecrã, com o mês atual por omissão.

**Entradas:** quatro linhas, base e subsídio do Rui e da Jéssica, preenchidas com os valores do fecho anterior. Pode haver linhas extra de rendimento (por exemplo um prémio), com pessoa e tipo.

**Cálculo da proposta**, numa função pura no servidor, usada pelo ecrã e pela API:
1. **Contas pessoais:** cada pessoa fica com o seu valor fixo na conta pessoal. O resto do rendimento dela vai para a Conjunta.
2. **Conjunta:** fica com o seu valor fixo. Tudo o que estiver acima disso é alocado às poupanças, por esta ordem:
   1. **poupanças fixas,** com o valor da regra;
   2. **poupanças com objetivo,** com `(objetivo − saldo atual antes desta alocação) ÷ meses até à data-limite, incluindo o mês da data`, arredondado ao cêntimo e nunca abaixo de 0. Se o objetivo já foi atingido, recebem 0;
   3. **eventos,** com a soma dos eventos do mês M, para a poupança "Eventos";
   4. **a sobra,** incluindo os cêntimos de arredondamento, vai para a poupança escolhida nas regras: o **Fundo de Emergência** (decisão do utilizador).
3. **O cálculo usa só os rendimentos e as regras.** O que ficou de meses anteriores nas contas não entra; fica lá como margem. *(decisão minha)*

**Pré-visualização:**
- Mostra a proposta de forma visual: rendimentos por pessoa, para onde vai cada euro e as barras de progresso das poupanças com objetivo.
- **Qualquer linha pode ser alterada só para esse mês**, sem mudar a regra.
- **O total distribuído tem de ser igual ao total recebido.** Se não chegar para tudo, mostra o défice e só permite confirmar depois de ajustarem.

**Confirmar** cria, numa só transação SQL, usando as funções atómicas que já existem:
- uma entrada de rendimento por linha, na conta pessoal da pessoa, com a categoria (Salário, Subsídio de alimentação…), o membro e o **mês de referência M**;
- uma transferência de cada conta pessoal para a Conjunta, com o excedente acima do fixo;
- as alocações de poupança a partir da Conjunta (movimento "allocate");
- um registo do fecho, com o mês, as entradas, as linhas finais e a ligação a cada movimento criado.

**Regras de fecho:**
- **Só há um fecho por mês.** Abrir um mês já fechado mostra esse fecho.
- **Anular um fecho** reverte atomicamente tudo o que ele criou. Fica bloqueado se algum desses movimentos tiver sido editado ou apagado entretanto; nesse caso a app indica quais.

**Poupanças anuais** (marcadas como "anual" na poupança): quando a despesa é paga com um movimento "spend" dessa poupança, ou quando a data-limite passa, a data-limite avança um ano e o objetivo mantém-se. O saldo restante, se houver, fica na poupança.

**Eventos:**
- Cada evento tem nome, mês, dia opcional (só para mostrar) e valor, e repete-se todos os anos.
- A despesa do evento é paga da poupança "Eventos" com um movimento "spend".
- A lista inicial é colada pelo utilizador e carregada uma vez.

## 6. Contas e migração do histórico

1. **Novo Banco passa a chamar-se "Conjunta".** Mantém o id, por isso todo o histórico fica: transações, poupanças, recorrências, transferências.
2. **Moey, Moey Jé e Santander ficam arquivadas.** Saem de todos os seletores, do painel e dos totais, mas não são apagadas.
3. **Os 8 ordenados de abril a junho de 2026** que estão nessas contas passam para a Conjunta, com o mesmo membro e a mesma categoria:
   - Rui: 2 no Moey e 3 no Santander;
   - Jéssica: 3 no Moey Jé.
   - As transferências desses meses não mudam.
4. **São criadas as contas "Rui" e "Jéssica",** cada uma com um único dono.
5. **Saldos iniciais:**
   - Conjunta, Rui e Jéssica recebem um **acerto de saldo** para o valor real do Revolut, no dia em que o utilizador o indicar.
   - O acerto é um movimento próprio. Não conta como gasto nem como rendimento.
6. **Mês de referência dos rendimentos:**
   - Cada rendimento passa a ter um mês de referência.
   - No histórico é calculado assim: data no dia 20 ou mais → mês seguinte; caso contrário → o próprio mês.
   - Nos fechos novos é M.
7. **A migração é um script SQL idempotente com rollback,** testado no staging (cópia da produção), como os anteriores.

## 7. Painel (segundo a maquete)

**Topo:** o mês e os separadores **Conjunta** (por omissão), Rui, Jéssica e Todas. Todos os números seguem o separador escolhido.

**De cima para baixo:**
1. **Gasto este mês:** um cartão em destaque com um anel de progresso face ao valor fixo, o gasto e o **disponível (fixo − gasto)**.
2. **Disponível por conta:** só no separador "Todas"; uma barra por conta.
3. **Por categoria:** ícone colorido, valor e uma barra com a percentagem do gasto do mês. Sem orçamentos.
4. **Recorrentes por pagar este mês:** uma barra segmentada "N de M pagas" e uma lista com o dia e o valor.
5. **Poupanças:**
   - o total;
   - uma barra única dividida pelas cores de cada poupança;
   - uma lista compacta em duas colunas (bolinha de cor, nome, valor), sem cartões;
   - um link para o ecrã de poupanças.
6. **Entrou este mês:** o total, uma barra dividida entre Rui e Jéssica, e o salário e o subsídio de cada um, pelo mês de referência.
7. **Últimos 6 meses:** colunas com o gasto mensal e uma linha no valor fixo.
8. **Análise**, mais abaixo: escolher mês ou ano e ver a evolução dos gastos e dos rendimentos por pessoa (o que substitui um ecrã de rendimentos).

**Regras do painel:**
- **O gasto conta pela data da despesa,** no mês civil.
- **Os rendimentos contam pelo mês de referência.**
- **Ficam fora dos totais:** transferências entre contas, alocações e libertações de poupanças, e acertos de saldo.
- **O que sai:**
  - os gráficos de percentagem e de gastos por conta passam a filtros da análise;
  - o widget de orçamento por categoria desaparece;
  - os movimentos recentes ficam no ecrã de transações.
- **Visual:**
  - um cartão principal escuro, cores próprias para cada conta, ícones nas categorias e barras de progresso;
  - a funcionar bem no telemóvel primeiro;
  - acessível, com contraste e rótulos.

## 8. API para o agente

- **Pré-visualizar o fecho:** recebe o mês e os rendimentos e devolve a proposta.
- **Confirmar o fecho:** recebe o mês, os rendimentos e os ajustes, e devolve o fecho criado.
- **Consultar** as regras, os eventos do mês e o fecho de um mês.
- **Autenticação** como hoje. O agente passa a criar as despesas nas contas Conjunta, Rui ou Jéssica.
- **Compatibilidade:** a criação de transações não muda de formato. Nomes de contas antigas deixam de ser aceites, porque estão arquivadas.

## 9. Decisões minhas (confirmáveis)

1. **O fecho usa só rendimentos e regras;** o saldo que sobra de meses anteriores fica nas contas.
2. **Fórmula das poupanças com objetivo,** arredondamento e destino dos cêntimos, como em §5.
3. **Mês de referência do histórico pelo corte no dia 20.**
4. **As contas antigas são arquivadas, não apagadas.**
5. **Anular um fecho fica bloqueado** se os seus movimentos tiverem sido alterados.
6. **A tabela `category_budgets` fica na base de dados sem uso;** só sai a UI.
7. **Gráficos:** continuar com a biblioteca já instalada (Recharts), mais barras e anéis desenhados em CSS/SVG. Não entra nenhuma dependência pesada nova.

### Decisões após a revisão do construtor (minhas)

8. **Data dos movimentos do Confirmar:** é o dia em que se confirma o fecho. O mês M fica guardado à parte, no mês de referência.
9. **"Por pessoa" na análise quer dizer por conta:** Conjunta, Rui e Jéssica são três séries. Não há atribuição das despesas da Conjunta a uma pessoa.
10. **Rendimento menor que o fixo da pessoa:** a conta pessoal fica com o que entrou, não se transfere nada e a diferença aparece como défice a ajustar. O mesmo vale se a Conjunta não chegar ao seu fixo.
11. **Data-limite passada numa poupança anual:** avança um ano de forma "preguiçosa", ao calcular o fecho e ao ler a poupança. Não precisa de agendador. Na fórmula, os meses até à data-limite nunca são menos de 1.
12. **O fecho guarda, para cada linha, o valor da regra e o valor final,** para se ver o que foi ajustado.
13. **Poupanças existentes** (verificado no staging):
    - já existem Férias, Fundo de Emergência, Manutenção Carros, os 5 selos e seguros, "Presentes/Eventos do mês" (que passa a ser a poupança de eventos) e "Oferecido";
    - "Oferecido" já tem o objetivo atingido, por isso recebe 0 e não é anual;
    - a classificação **fixa ou por objetivo** segue a regra: com data-limite → por objetivo, sem data-limite → valor fixo da regra;
    - o Fundo de Emergência recebe a sobra: a migração tira-lhe o objetivo e a data-limite;
    - a fórmula de §5 confirma-se com o fecho de novembro: Seguro Audi 20,25 € e Seguro Moto 11,18 € batem ao cêntimo;
    - os valores iniciais das regras são os do relatório de novembro;
    - os saldos reais para os acertos são escritos pelo utilizador no ecrã.

## 10. O que fica para quem constrói

- O modelo de dados exato: regras, eventos, fechos e as linhas de cada fecho, o mês de referência nas transações, a marca "anual" nas poupanças e o tipo "acerto".
- As funções SQL `*_v1` de confirmar e anular o fecho, no padrão das existentes, com testes no harness.
- O desenho dos ecrãs de Fecho e de Regras, no estilo da maquete.
- **Testes:**
  - o cálculo do fecho, com o exemplo de novembro ajustado ao modelo novo (fixos 650/150/150, poupanças fixas e por objetivo, eventos 40 €, sobra para o Fundo de Emergência), batendo ao cêntimo com o total;
  - o défice;
  - as poupanças anuais;
  - a migração no staging: contagens, saldos e mês de referência.
- A ordem de deploy, SQL primeiro e código depois, como no resto do projeto.
