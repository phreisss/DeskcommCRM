/**
 * A provisionadora do módulo imobiliário (ADR-0002, D2/D4/D5) — ticket M01.
 *
 * O molde cobra a forma (sem parâmetro, EXECUTE só de `service_role`, corpo que
 * não mexe no núcleo) e o efeito (cria exatamente as tabelas abaixo, protegidas,
 * idempotente, núcleo intocado). As policies são por papel — leitura da
 * imobiliária, escrita de `manager` para cima (ou do corretor liberado, M02) —,
 * por isso a proteção é própria do módulo. O comportamento por papel e entre
 * imobiliárias está em `imobiliario-modulo.test.ts` (M01) e
 * `imobiliario-imoveis.test.ts` (M02).
 */
import { moldeDeProvisionadora } from "./molde-de-provisionadora";

moldeDeProvisionadora({
  modulo: "imobiliario",
  // M02 (migration 9719): a configuração da imobiliária ("corretor pode cadastrar").
  // M03 (migration 9723): os campos personalizados e os valores de cada imóvel.
  // M05 (migration 9724): as buscas que a Lia fez, gravadas no contato e no negócio.
  // M06 (migration 9725): os encaminhamentos ao corretor.
  tabelas: [
    "imoveis_detalhes",
    "imobiliario_configuracoes",
    "imoveis_campos",
    "imoveis_valores",
    "imoveis_buscas",
    "imoveis_encaminhamentos",
    "imoveis_importacoes",
    "imoveis_avisos",
  ],
  protecaoPropria: [
    "imoveis_detalhes",
    "imobiliario_configuracoes",
    "imoveis_campos",
    "imoveis_valores",
    "imoveis_buscas",
    "imoveis_encaminhamentos",
    "imoveis_importacoes",
    "imoveis_avisos",
  ],
});
