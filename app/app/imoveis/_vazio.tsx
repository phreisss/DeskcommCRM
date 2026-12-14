"use client";

import { EmptyState } from "@/components/empty";
import { Card } from "@/components/ui/card";
import { useT } from "@/hooks/i18n/useT";
import { House } from "@/lib/ui/icons";

/**
 * O estado vazio de Imóveis (M01): a imobiliária ainda não tem imóvel.
 *
 * Diz o que aparece aqui e, para quem pode cadastrar, o próximo passo. Não
 * promete o que o M01 ainda não faz (foto, preço, oferta pela IA). O
 * corretor não cadastra, então não recebe um botão que daria em recusa.
 */
export function ImoveisVazio({ podeCadastrar }: { podeCadastrar: boolean }) {
  const t = useT();
  return (
    <Card>
      <EmptyState
        icon={House}
        headline={t("Nenhum imóvel cadastrado ainda")}
        subcopy={
          podeCadastrar
            ? t("Cadastre os imóveis que a imobiliária tem para vender ou alugar, com cidade, bairro, quartos, vagas e a situação de cada um.")
            : t("Quando o gestor cadastrar os imóveis, eles aparecem aqui para você consultar durante o atendimento.")
        }
        primary={podeCadastrar ? { label: t("Cadastrar o primeiro imóvel"), href: "/app/imoveis/novo" } : undefined}
      />
    </Card>
  );
}
