/**
 * A provisionadora do módulo imobiliário (ADR-0002, D2/D4/D5) — ticket M01.
 *
 * O molde cobra a forma (sem parâmetro, EXECUTE só de `service_role`, corpo que
 * não mexe no núcleo) e o efeito (cria exatamente `imoveis_detalhes`, protegida,
 * idempotente, núcleo intocado). A policy é por papel — leitura da imobiliária,
 * escrita de `manager` para cima —, por isso a proteção é própria do módulo.
 * O comportamento por papel e entre imobiliárias está em
 * `imobiliario-modulo.test.ts`.
 */
import { moldeDeProvisionadora } from "./molde-de-provisionadora";

moldeDeProvisionadora({
  modulo: "imobiliario",
  tabelas: ["imoveis_detalhes"],
  protecaoPropria: ["imoveis_detalhes"],
});
