export function track_purchase_completed(client: { track(name: string, props: Record<string, string | number | boolean>): void }, p_product: string, p_price: number) {
  client.track("purchase_completed", {"product": p_product, "price": p_price});
}
export function track_trial_started(client: { track(name: string, props: Record<string, string | number | boolean>): void }, p_annual: boolean) {
  client.track("trial_started", {"annual": p_annual});
}
export function track_demo_tap(client: { track(name: string, props: Record<string, string | number | boolean>): void }) {
  client.track("demo_tap", {});
}
