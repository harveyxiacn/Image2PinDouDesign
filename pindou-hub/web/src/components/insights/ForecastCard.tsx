import { DeliveryAlerts } from "./DeliveryAlerts";

export function ForecastCard() {
  return <div className="fc-card" data-forecast-card>
    <DeliveryAlerts link={<a className="meta" href="#/insights?focus=forecast" data-forecast-link>查看中长期备料预算</a>} />
  </div>;
}
