"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";

/**
 * "Corretores podem cadastrar imóveis" — só o gestor vê (M02). Desligado, o
 * corretor não vê o botão e o banco recusa a gravação
 * (`fn_imobiliario_pode_cadastrar`). Grava no mesmo clique: é um interruptor,
 * não um formulário.
 */
export function PermissaoDoCorretor({ ligada }: { ligada: boolean }) {
  const t = useT();
  const router = useRouter();
  const [valor, setValor] = React.useState(ligada);
  const [salvando, setSalvando] = React.useState(false);

  async function mudar(novo: boolean) {
    setValor(novo);
    setSalvando(true);
    try {
      await apiClient.put("/api/v1/imoveis/configuracao", { corretor_cadastra: novo });
      toast.success(
        t(
          novo
            ? "Corretores liberados para cadastrar imóveis"
            : "Só gestores cadastram imóveis agora",
        ),
      );
      router.refresh();
    } catch (e) {
      setValor(!novo);
      showApiError(e);
    } finally {
      setSalvando(false);
    }
  }

  return (
    <div className="flex items-start justify-between gap-4 rounded-lg border border-border px-4 py-3">
      <div>
        <label htmlFor="corretor-cadastra" className="text-sm font-medium">
          {t("Corretores podem cadastrar imóveis")}
        </label>
        <p className="mt-0.5 text-xs text-text-muted">
          {t("Ligado, o corretor cadastra, edita, envia fotos e muda a situação dos imóveis.")}
        </p>
      </div>
      <Switch
        id="corretor-cadastra"
        checked={valor}
        disabled={salvando}
        onCheckedChange={(v) => void mudar(v)}
        data-testid="corretor-cadastra"
      />
    </div>
  );
}
