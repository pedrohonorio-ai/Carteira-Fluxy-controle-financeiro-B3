// Textos jurídicos do Fluxy (termos de uso, política de privacidade e
// aviso de não-recomendação), em português claro.
//
// Este módulo é a fonte única de conteúdo: as páginas estáticas da
// landing (landing/termos.html, landing/privacidade.html e
// landing/disclaimer.html) espelham exatamente os textos daqui, com a
// mesma versão e data. Ao alterar qualquer documento, atualize
// LEGAL_VERSION e LEGAL_UPDATED_LABEL e regenere/atualize as páginas.
//
// Os trechos marcados com [REVISAR] precisam de validação jurídica
// e/ou contábil antes de o Fluxy começar a cobrar. Não invente
// CNPJ, endereço ou telefone: a identificação do prestador ainda
// está pendente dessa revisão.

export const LEGAL_VERSION = '2026-12-11.1';
export const LEGAL_UPDATED_LABEL = '11 de dezembro de 2026';
export const CONTACT_EMAIL = 'dashfire@gmail.com';

export type LegalDocId = 'termos' | 'privacidade' | 'disclaimer';

export interface LegalSecao {
  titulo: string;
  paragrafos: string[];
  itens?: string[];
}

export interface LegalDoc {
  id: LegalDocId;
  titulo: string;
  resumo: string;
  secoes: LegalSecao[];
}

/**
 * Diz se o usuário ainda precisa aceitar a versão atual dos termos:
 * `true` quando não há perfil, quando a versão aceita está ausente
 * ou quando ela é diferente de LEGAL_VERSION.
 */
export function needsTermsAcceptance(
  profile: { termosAceitosVersao?: string } | null | undefined,
): boolean {
  return !profile || profile.termosAceitosVersao !== LEGAL_VERSION;
}

export const LEGAL_DOCS: LegalDoc[] = [
  {
    id: 'termos',
    titulo: 'Termos de uso',
    resumo:
      'O Fluxy é uma ferramenta de organização e cálculo para acompanhar sua carteira na B3. Ele não recomenda investimentos, não faz apuração fiscal e não substitui contador nem profissional certificado. Você é responsável pelas suas decisões, pelo pagamento de impostos e pela sua declaração.',
    secoes: [
      {
        titulo: '1. Quem oferece o Fluxy',
        paragrafos: [
          'Estes termos regulam o uso do aplicativo Fluxy e das páginas do Fluxy na internet (incluindo a lista de espera). Ao criar uma conta ou usar o aplicativo, você concorda com estes termos, com a política de privacidade e com o aviso de não-recomendação.',
          '[REVISAR: identificação completa do prestador — nome ou razão social, CPF ou CNPJ e endereço — a ser incluída aqui antes do início das cobranças.]',
          `O canal de contato do Fluxy é o e-mail ${CONTACT_EMAIL}.`,
        ],
      },
      {
        titulo: '2. O que o Fluxy é',
        paragrafos: [
          'O Fluxy é uma ferramenta de organização e cálculo para você acompanhar sua carteira de investimentos na B3 (ações, FIIs, ETFs e BDRs): posições, preço médio, dividendos pagos e anunciados, proventos, metas, indicadores fundamentalistas, rentabilidade estimada e estimativas de imposto de renda sobre operações.',
          'Você alimenta o Fluxy importando arquivos oficiais que você mesmo baixa da B3 ou da sua corretora, ou lançando dados manualmente. O Fluxy nunca pede, nunca recebe e nunca guarda a senha da sua conta na B3 ou na corretora, e não acessa suas contas em seu nome.',
        ],
      },
      {
        titulo: '3. O que o Fluxy não é',
        paragrafos: [
          'É importante deixar isso bem claro, porque é o limite do serviço:',
        ],
        itens: [
          'Não é recomendação de investimento nem consultoria de investimentos. O Fluxy não sugere comprar, vender ou manter nenhum ativo, nem indica alocação personalizada, e não é analista, gestor ou instituição financeira regulada pela CVM para essas atividades.',
          'Não é serviço contábil nem apuração fiscal. Os valores de imposto de renda exibidos são estimativas de uma ferramenta de cálculo: o Fluxy não apura o imposto devido, não gera DARF e não faz a sua declaração.',
          'Não garante rentabilidade, resultado, nem a precisão ou a atualidade dos dados exibidos.',
        ],
      },
      {
        titulo: '4. Estimativas e sua responsabilidade',
        paragrafos: [
          'Vários números do Fluxy são estimativas e aparecem rotulados como estimados ou indicativos: imposto de renda estimado, rentabilidade, comparação com índices de referência (benchmarks), indicadores fundamentalistas, preço-teto e projeções de renda. Eles dependem dos dados que você importou e de dados de mercado de terceiros, que podem estar atrasados, incompletos ou errados.',
          'Você é o único responsável pelas suas decisões de investimento, pelo pagamento de impostos (incluindo a emissão e o pagamento do DARF) e pela sua declaração de imposto de renda. Antes de pagar, declarar ou decidir, confira os números nas fontes oficiais: o informe de rendimentos e as notas de corretagem da sua corretora, os dados da B3 e a legislação vigente. Em caso de dúvida, procure um contador ou um profissional de investimentos certificado.',
        ],
      },
      {
        titulo: '5. Sua conta',
        paragrafos: [
          'O acesso ao aplicativo é feito com login do Google. Você é responsável por manter a segurança da sua conta do Google e por tudo o que acontecer na sua conta do Fluxy. Se suspeitar de acesso indevido, avise pelo e-mail de contato.',
          'A conta é pessoal: não compartilhe seu acesso nem use a conta de outra pessoa. [REVISAR: idade mínima para usar o Fluxy — a proposta atual é 18 anos, alinhada à política de privacidade.]',
        ],
      },
      {
        titulo: '6. Uso permitido e proibido',
        paragrafos: [
          'Você pode usar o Fluxy para organizar e acompanhar a sua própria carteira. É proibido:',
        ],
        itens: [
          'usar o Fluxy para fins ilícitos ou em desacordo com estes termos e com a lei brasileira;',
          'tentar acessar dados, contas ou áreas restritas de outras pessoas, ou burlar mecanismos de segurança e de controle de acesso;',
          'sobrecarregar, automatizar acessos abusivos ou interferir no funcionamento do serviço e dos seus provedores;',
          'revender, sublicenciar ou oferecer o acesso ao Fluxy a terceiros como se fosse seu serviço.',
        ],
      },
      {
        titulo: '7. Planos e cobrança',
        paragrafos: [
          'O Fluxy tem um plano gratuito e pode oferecer planos pagos, com recursos adicionais. O que cada plano inclui, o preço e as condições de pagamento são apresentados de forma clara antes da compra; nada é cobrado sem a sua confirmação.',
          'Quando a oferta for de pagamento único chamado de “vitalício”, isso significa: acesso ao produto enquanto o serviço existir, incluindo as atualizações necessárias para manter o produto funcionando e as atualizações fiscais obrigatórias decorrentes de mudança na legislação que afete os cálculos já oferecidos. “Vitalício” não é uma promessa de que o serviço existirá para sempre, nem inclui automaticamente módulos novos e independentes, que podem ser oferecidos e cobrados à parte, sempre com preço e condições claros antes da compra.',
          'Pagamento único não renova: não há renovação surpresa nem cobrança recorrente escondida. Se um dia houver assinatura, o preço, o período e a forma de cancelar serão apresentados de forma clara antes da contratação, e o cancelamento será simples, sem multa por cancelar.',
          'Os preços podem mudar para novos compradores a qualquer momento. Quem já comprou o acesso vitalício não é afetado por aumento de preço do mesmo produto.',
          '[REVISAR: direito de arrependimento e reembolso — a proposta é respeitar o prazo de 7 dias do art. 49 do Código de Defesa do Consumidor para compras feitas fora do estabelecimento, com reembolso integral nesse prazo; confirmar o procedimento, o canal do pedido e o prazo de devolução do valor antes de cobrar.]',
        ],
      },
      {
        titulo: '8. Disponibilidade, beta e dados de terceiros',
        paragrafos: [
          'O Fluxy está em fase beta. Isso significa que o serviço pode ter indisponibilidade, lentidão, erros de cálculo ou de exibição e mudanças de recursos enquanto é aperfeiçoado. Fazemos o esforço razoável para corrigir problemas, mas não garantimos funcionamento ininterrupto nem ausência de erros.',
          'Cotações, dividendos anunciados e dados fundamentalistas vêm de provedores de mercado terceiros e são exibidos com atraso. Esses dados podem divergir dos valores oficiais da B3 e das corretoras. Não garantimos a precisão, a completude ou a continuidade dessas fontes.',
        ],
      },
      {
        titulo: '9. Seus dados, backup e exportação',
        paragrafos: [
          'Os dados da sua carteira são seus. O tratamento deles é explicado na política de privacidade. O aplicativo oferece exportação total dos seus dados; recomendamos que você exporte e guarde uma cópia periodicamente. O backup das suas cópias exportadas é responsabilidade sua: se você apagar seus dados ou encerrar a conta, não conseguimos recuperá-los depois da exclusão.',
        ],
      },
      {
        titulo: '10. Encerramento da conta e do serviço',
        paragrafos: [
          `Você pode parar de usar o Fluxy a qualquer momento e pode pedir a exclusão da sua conta e dos seus dados pelo e-mail ${CONTACT_EMAIL}, conforme a política de privacidade.`,
          'Podemos suspender ou encerrar contas que violem estes termos, em especial nos casos de uso ilícito, tentativa de acesso a dados de terceiros ou abuso do serviço.',
          'Se um dia o serviço for encerrado de forma definitiva, avisaremos com antecedência razoável pelos canais disponíveis (aplicativo e e-mail) e manteremos uma janela para você exportar seus dados antes do desligamento. [REVISAR: prazo mínimo desse aviso prévio e da janela de exportação, e o tratamento de quem pagou pelo acesso vitalício nesse cenário.]',
        ],
      },
      {
        titulo: '11. Alterações destes termos',
        paragrafos: [
          'Estes termos podem ser atualizados, por exemplo para refletir novos recursos, mudanças na lei ou ajustes de cobrança. Cada versão tem um número e uma data. Quando houver uma nova versão, o aplicativo pedirá o seu novo aceite antes de continuar o uso; mudanças relevantes também serão avisadas no aplicativo ou por e-mail. Se você não concordar com a nova versão, poderá parar de usar o serviço e pedir a exclusão da conta e dos dados.',
        ],
      },
      {
        titulo: '12. Limitação de responsabilidade',
        paragrafos: [
          'Na medida permitida pela lei brasileira, o Fluxy é fornecido “como está”, sem garantia de que os cálculos, estimativas e dados de terceiros estejam livres de erro. Não respondemos por decisões de investimento tomadas com base nas informações exibidas, nem por impostos pagos a maior ou a menor, multas ou prejuízos decorrentes do uso das estimativas sem a conferência nas fontes oficiais.',
          '[REVISAR: redação e limites da limitação de responsabilidade à luz do Código de Defesa do Consumidor, incluindo eventual teto vinculado ao valor pago pelo usuário e as hipóteses que a lei não permite limitar.]',
        ],
      },
      {
        titulo: '13. Lei aplicável e foro',
        paragrafos: [
          'Estes termos são regidos pela lei brasileira.',
          '[REVISAR: foro competente para resolver conflitos — foro do domicílio do consumidor, conforme o Código de Defesa do Consumidor, ou comarca do prestador; definir a redação final com validação jurídica.]',
        ],
      },
      {
        titulo: '14. Contato',
        paragrafos: [
          `Dúvidas sobre estes termos, pedidos de exclusão de conta e exercício de direitos sobre seus dados: ${CONTACT_EMAIL}.`,
        ],
      },
    ],
  },
  {
    id: 'privacidade',
    titulo: 'Política de privacidade',
    resumo:
      'Tratamos apenas os dados necessários para o Fluxy funcionar: sua conta do Google, a carteira que você importa e o que você cadastra. Não vendemos seus dados, não pedimos senha da B3 ou da corretora e você pode pedir acesso, correção e exclusão pelo e-mail de contato.',
    secoes: [
      {
        titulo: '1. A quem esta política se aplica',
        paragrafos: [
          'Esta política vale para o aplicativo Fluxy e para a lista de espera do Fluxy (a página de inscrição do beta). Ela explica quais dados pessoais tratamos, para quê, com qual base legal da Lei Geral de Proteção de Dados (LGPD), por quanto tempo e quais são os seus direitos.',
          'Duas coisas desde já: não vendemos, alugamos ou cedemos seus dados para marketing de terceiros; e o Fluxy nunca pede nem guarda a senha da sua conta na B3 ou na corretora — a importação da carteira é feita por arquivo oficial que você baixa e envia, ou por lançamento manual.',
        ],
      },
      {
        titulo: '2. Dados que tratamos no aplicativo',
        paragrafos: ['No aplicativo, tratamos somente o necessário para o serviço funcionar:'],
        itens: [
          'Dados da conta do Google, usados para login: nome, e-mail e foto de perfil, conforme você autoriza no login do Google.',
          'Dados da carteira que você importa ou lança: transações, posições, proventos e dividendos, preço médio e demais informações dos arquivos oficiais da B3/corretora que você envia.',
          'Dados que você cadastra no aplicativo: metas, outros ativos informados manualmente, anotações e registros de evolução do patrimônio (snapshots).',
          'Feedback que você envia pelo aplicativo, quando você decide enviar.',
          'Eventos de ativação e de uso do produto (por exemplo, concluir a importação ou abrir uma tela), somente se você der consentimento para essa medição. Sem consentimento, esses eventos não são coletados; você pode retirar o consentimento a qualquer momento nas configurações (opt-out), sem perder o acesso ao serviço.',
          'Dados técnicos mínimos de funcionamento e segurança, como registros de acesso e de erro necessários para operar e proteger o serviço.',
        ],
      },
      {
        titulo: '3. Dados da lista de espera',
        paragrafos: [
          'Na lista de espera, coletamos apenas o mínimo necessário: seu e-mail; suas respostas às perguntas do formulário (o que você quer acompanhar, qual oferta te interessa e, se você responder, quais ativos o Fluxy ainda não cobre); e o registro do seu consentimento, com data e hora da inscrição.',
          'Não coletamos dados de carteira, CPF, endereço, dados bancários ou de pagamento na página da lista de espera.',
        ],
      },
      {
        titulo: '4. Para que usamos e qual é a base legal (LGPD)',
        paragrafos: ['Cada finalidade tem uma base legal prevista na LGPD:'],
        itens: [
          'Criar e manter sua conta, autenticar o login e exibir e calcular a sua carteira, metas e estimativas: execução do contrato que você firma ao aceitar os termos de uso (art. 7º, V).',
          'Enviar o convite do beta e e-mails da lista de espera, e medir o interesse nas ofertas: consentimento (art. 7º, I), que você pode retirar a qualquer momento.',
          'Coletar eventos de ativação e de uso para entender o que funciona no produto: consentimento (art. 7º, I), com opt-out nas configurações.',
          'Responder ao seu feedback e às suas mensagens de suporte: execução do contrato e, quando aplicável, consentimento ao enviar a mensagem (art. 7º, V e I).',
          'Proteger o serviço contra abuso e fraude, manter registros de segurança e cumprir obrigações legais ou regulatórias: legítimo interesse e cumprimento de obrigação legal (art. 7º, IX e II). [REVISAR: enquadramento final das hipóteses de legítimo interesse e de segurança.]',
        ],
      },
      {
        titulo: '5. Resumo mensal com inteligência artificial',
        paragrafos: [
          'Se você usar o recurso de resumo mensal, os fatos do mês da sua carteira são calculados pelo código do Fluxy (por exemplo, dividendos recebidos, variação do patrimônio e principais movimentações) e enviados ao provedor de inteligência artificial apenas para redigir o texto do resumo, em linguagem clara. O provedor não calcula os números e o texto gerado não é recomendação de investimento.',
          'Enviamos somente os fatos necessários para a redação daquele resumo. Não enviamos sua senha de nada (não temos senhas suas), nem usamos o resumo para treinar modelos de terceiros por nossa iniciativa. [REVISAR: confirmar as condições de uso e retenção do provedor de IA contratado e refletir aqui o que ele faz com os dados enviados.]',
        ],
      },
      {
        titulo: '6. Com quem compartilhamos: provedores',
        paragrafos: [
          'Não vendemos seus dados. Compartilhamos dados apenas com os provedores necessários para o serviço funcionar, na medida do necessário:',
        ],
        itens: [
          'Google/Firebase: autenticação (login com Google), banco de dados e infraestrutura do aplicativo.',
          'Provedor de cotações e dados de mercado (brapi): recebe apenas os códigos dos ativos consultados para devolver preços e indicadores; não recebe sua identidade nem a composição da sua carteira como um todo.',
          'Provedor de inteligência artificial (Google Gemini): recebe os fatos calculados do resumo mensal e as consultas que você fizer aos recursos de IA, somente para gerar a resposta.',
          'Serviço que recebe as inscrições da lista de espera: armazena as inscrições fora do banco de dados do aplicativo, com acesso restrito à equipe do Fluxy.',
        ],
      },
      {
        titulo: '7. Transferência internacional de dados',
        paragrafos: [
          'Alguns provedores (Google/Firebase e Google Gemini) podem processar e armazenar dados fora do Brasil. Nesses casos, a transferência internacional segue as hipóteses e garantias previstas na LGPD (arts. 33 a 36) e os contratos com esses provedores.',
          '[REVISAR: países de destino, mecanismo de transferência adotado por cada provedor e redação final desta seção.]',
        ],
      },
      {
        titulo: '8. Por quanto tempo guardamos (retenção)',
        paragrafos: ['Guardamos cada dado só pelo tempo necessário:'],
        itens: [
          'Dados da conta e da carteira: enquanto a sua conta estiver ativa. Se você pedir a exclusão da conta, apagamos seus dados pessoais em até [REVISAR: prazo, por exemplo 30 dias] após a confirmação do pedido, salvo o que a lei obrigar a manter por prazo maior.',
          'Lista de espera: enquanto a lista estiver ativa e por até 12 meses após o encerramento do beta; depois, as inscrições são apagadas.',
          'Feedback e eventos de ativação/uso: [REVISAR: prazo de retenção, por exemplo enquanto forem úteis para melhorar o produto, com eliminação ou anonimização ao fim do prazo.]',
          'Registros de segurança e de acesso: pelo prazo necessário à segurança do serviço e ao cumprimento de obrigações legais. [REVISAR: prazo.]',
        ],
      },
      {
        titulo: '9. Seus direitos como titular (LGPD, art. 18)',
        paragrafos: [
          'Você pode, a qualquer momento e gratuitamente, pedir: confirmação de que tratamos seus dados; acesso aos dados; correção de dados incompletos, inexatos ou desatualizados; anonimização, bloqueio ou eliminação de dados desnecessários, excessivos ou tratados em desacordo com a LGPD; portabilidade, observada a regulamentação; eliminação dos dados tratados com o seu consentimento; informação sobre com quem compartilhamos seus dados; e revogação do consentimento, quando o tratamento se basear nele.',
          `Para exercer qualquer direito — incluindo a exclusão da conta e dos dados — escreva para ${CONTACT_EMAIL} a partir do e-mail da sua conta, para confirmarmos sua identidade. Responderemos no prazo previsto na LGPD. Se você estiver na lista de espera, também pode responder a qualquer e-mail do Fluxy pedindo a exclusão.`,
        ],
      },
      {
        titulo: '10. Encarregado pelo tratamento de dados (DPO)',
        paragrafos: [
          `O canal para assuntos de privacidade e proteção de dados é ${CONTACT_EMAIL}.`,
          '[REVISAR: indicação formal do encarregado (DPO), com nome e contato, ou enquadramento em hipótese de dispensa prevista na regulamentação da ANPD.]',
        ],
      },
      {
        titulo: '11. Segurança',
        paragrafos: [
          'Adotamos medidas técnicas e organizacionais proporcionais ao serviço: tráfego por HTTPS, autenticação pelo Google (sem senha própria para vazar), regras de acesso que limitam cada usuário aos seus próprios dados e acesso interno restrito. Nenhum sistema é 100% seguro; se ocorrer um incidente de segurança relevante envolvendo seus dados, comunicaremos você e a ANPD conforme a LGPD.',
        ],
      },
      {
        titulo: '12. Cookies e armazenamento local',
        paragrafos: [
          'O aplicativo e as páginas do Fluxy usam armazenamento local do navegador/aparelho apenas para o funcionamento: manter sua sessão de login, guardar preferências e permitir o uso como aplicativo instalável (PWA), incluindo o cache de arquivos do próprio aplicativo. Não usamos cookies de publicidade nem de rastreamento para marketing de terceiros. Você pode limpar esses dados nas configurações do navegador, mas isso pode encerrar sua sessão.',
        ],
      },
      {
        titulo: '13. Menores de idade',
        paragrafos: [
          'O Fluxy e a lista de espera são destinados a maiores de 18 anos. Não coletamos intencionalmente dados de menores. Se identificarmos uma conta de menor de idade, poderemos encerrá-la e apagar os dados. [REVISAR: idade mínima final, em conjunto com os termos de uso.]',
        ],
      },
      {
        titulo: '14. Alterações desta política',
        paragrafos: [
          'Se esta política mudar, a versão e a data de atualização mudam junto. Mudanças relevantes serão avisadas no aplicativo ou por e-mail e, quando exigirem novo aceite, o aplicativo pedirá esse aceite antes de continuar o uso.',
        ],
      },
    ],
  },
  {
    id: 'disclaimer',
    titulo: 'Aviso de não-recomendação',
    resumo:
      'O Fluxy organiza e calcula; ele não recomenda comprar ou vender nada. Imposto de renda, rentabilidade e indicadores são estimativas. Investir envolve risco, inclusive de perda do capital.',
    secoes: [
      {
        titulo: '1. O que o Fluxy é',
        paragrafos: [
          'O Fluxy é uma ferramenta de organização, cálculo e educação financeira para acompanhar uma carteira de investimentos na B3 (ações, FIIs, ETFs e BDRs): posições, preço médio, dividendos, proventos, metas, indicadores fundamentalistas, rentabilidade estimada e estimativas de imposto de renda.',
        ],
      },
      {
        titulo: '2. O que o Fluxy não é',
        paragrafos: ['Para não deixar dúvida:'],
        itens: [
          'Não é recomendação de investimento, oferta de valores mobiliários nem consultoria de investimentos;',
          'Não sugere compra, venda ou manutenção de nenhum ativo, nem alocação personalizada para o seu perfil;',
          'Não é analista, gestor, assessor ou instituição financeira, e não atua como tal perante a CVM;',
          'Não é serviço contábil: não apura imposto, não gera DARF e não faz declaração de imposto de renda;',
          'Não garante rentabilidade, resultado, nem a precisão dos dados e cálculos exibidos.',
        ],
      },
      {
        titulo: '3. Risco de investir',
        paragrafos: [
          'Investir envolve risco, inclusive de perda do capital aplicado, em especial em renda variável. Rentabilidade passada não garante rentabilidade futura. Nenhum indicador, projeção ou resumo exibido no Fluxy elimina esse risco nem transforma um ativo em “seguro” ou “garantido”.',
        ],
      },
      {
        titulo: '4. Dados de mercado e indicadores',
        paragrafos: [
          'As cotações são exibidas com atraso e vêm de fonte de mercado de terceiros; dividendos anunciados e dados fundamentalistas também podem mudar ou conter erros da fonte. Os indicadores (como P/L, P/VP, DY, ROE e preço-teto) são cálculos a partir dos dados disponíveis, estão marcados como indicativos e têm defasagem em relação aos balanços publicados. Um P/L alto, por exemplo, pode refletir lucro deprimido por eventos pontuais — não é, por si só, uma “oportunidade” nem um “problema”.',
        ],
      },
      {
        titulo: '5. Imposto de renda estimado',
        paragrafos: [
          'O imposto de renda exibido no Fluxy é uma estimativa produzida por uma ferramenta de cálculo a partir das operações que você importou ou lançou. Ele serve para você se organizar e ter uma noção de grandeza — não é a apuração oficial do imposto devido.',
          'Limites importantes dessa estimativa:',
        ],
        itens: [
          'O Fluxy não apura o imposto, não gera DARF e não faz a sua declaração. Emitir e pagar o DARF no prazo e declarar corretamente são responsabilidades suas.',
          'Day trade, opções e ETFs têm regras próprias e estão fora do cálculo estimado (ou são tratados de forma simplificada, conforme indicado na tela). Se você opera esses instrumentos, a estimativa não cobre essas operações.',
          'Prejuízos de meses anteriores não são compensados automaticamente na estimativa; a compensação permitida pela legislação precisa ser controlada e aplicada por você (ou pelo seu contador).',
          'A estimativa depende da completude e da correção dos dados importados: operação faltando, duplicada ou com valor errado muda o resultado. Eventos como bonificações, desdobramentos e amortizações também podem exigir ajustes manuais.',
        ],
      },
      {
        titulo: '6. Rentabilidade e comparação com índices',
        paragrafos: [
          'A rentabilidade da carteira e a comparação com índices de referência (benchmarks, como Ibovespa ou CDI) são estimativas calculadas a partir das suas movimentações, dos proventos registrados e das cotações disponíveis, com atraso. Diferenças de método (por exemplo, como aportes, retiradas e proventos entram na conta) fazem o número divergir de outras fontes, inclusive da sua corretora. Use esses números como referência de acompanhamento, não como extrato oficial.',
        ],
      },
      {
        titulo: '7. Resumo mensal e respostas de inteligência artificial',
        paragrafos: [
          'No resumo mensal, os fatos da sua carteira são calculados pelo código do Fluxy e a inteligência artificial apenas redige o texto a partir desses fatos. Mesmo assim, a IA pode errar: interpretar um número fora de contexto, omitir algo relevante ou redigir uma frase imprecisa. Confira os números nas telas da carteira antes de tirar conclusões.',
          'Nem o resumo mensal nem qualquer outra resposta de IA no aplicativo são recomendação de investimento: eles não dizem o que comprar, vender ou manter, nem sugerem alocação personalizada. Se algum texto parecer uma recomendação, trate-o como erro e desconsidere.',
        ],
      },
      {
        titulo: '8. Decida por conta própria, com ajuda profissional se precisar',
        paragrafos: [
          'As decisões de investimento, o pagamento de impostos e a declaração são seus. Antes de investir, estude o ativo, considere seus objetivos, prazo e tolerância a risco e, se necessário, procure um profissional certificado (assessor ou consultor de investimentos autorizado). Para impostos e declaração, procure um contador. Confira sempre os números nas fontes oficiais: notas de corretagem, informe de rendimentos da corretora e dados da B3.',
        ],
      },
    ],
  },
];
