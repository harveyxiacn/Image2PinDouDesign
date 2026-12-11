// 补货预告的数据钩子：总览卡片和洞察面板共用，周期选择按设备记在 localStorage。
import { useCallback, useMemo, useState } from "react";
import { useData } from "../../lib/db";
import { liveBatchesFor, readOrders } from "../../lib/orders";
import { forecastNeeds, price1200Of, type ForecastResult, type Horizon } from "../../lib/forecast";
import { currentSeller, withPrice1200 } from "../../lib/sellers";

const KEY = "ph.forecast.horizon";

function readHorizon(): Horizon {
  try {
    const v = Number(localStorage.getItem(KEY));
    return v === 1 || v === 3 ? v : 2;
  } catch { return 2; }
}

export function useForecast(): { result: ForecastResult; horizon: Horizon; setHorizon: (h: Horizon) => void } {
  const { patterns, txns, prefs } = useData();
  const [horizon, setH] = useState<Horizon>(readHorizon);
  const setHorizon = useCallback((h: Horizon) => {
    setH(h);
    try { localStorage.setItem(KEY, String(h)); } catch { /* 无痕模式等：本次仍然生效 */ }
  }, []);
  const result = useMemo(() => {
    const orders = readOrders(prefs);
    const seller = withPrice1200(currentSeller(prefs), price1200Of(prefs));
    return forecastNeeds({ patterns, txns, prefs, horizon, orders, liveBatches: liveBatchesFor(orders, txns), seller });
  }, [patterns, txns, prefs, horizon]);
  return { result, horizon, setHorizon };
}
