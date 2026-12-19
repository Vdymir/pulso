import {useState} from "react";
import {useApi} from "../hooks.ts";
import {money} from "../format.ts";
import type {TabProps} from "../AppView.tsx";
type Result = {variant:string; users:number; converted:number; rate:number; low:number; high:number; revenue:number; arpu:number};
const pct = (x:number)=>(100*x).toFixed(1)+"%";
export function ExperimentsTab({app,days}:TabProps){
  const [query,setQuery]=useState("");
  const {data,error} = useApi<Result[]>(query ? `/api/apps/${app.id}/experiments?days=${days}&${query}` : null);
  return <section className="stack card">
    <h2>Experimentos A/B</h2>
    <p>Configura un reparto en Flags. Se atribuyen las conversiones y los ingresos de producción desde la primera exposición por usuario, si ocurrió en el período elegido.</p>
    <form className="row" onSubmit={e=>{
      e.preventDefault();
      const form=new FormData(e.currentTarget);
      setQuery(new URLSearchParams({key:String(form.get("key")),goal:String(form.get("goal"))}).toString());
    }}>
      <input name="key" aria-label="Flag" placeholder="paywall_v2" required/>
      <input name="goal" aria-label="Evento de conversión" placeholder="purchase_completed" required/>
      <button className="primary">Comparar</button>
    </form>
    {error && <div className="error-box">{error}</div>}
    {data?.length===0 && <p>Sin exposiciones para este período.</p>}
    {data?.map(r=><article key={r.variant} className="stack">
      <h3>{r.variant} · {pct(r.rate)}</h3>
      <meter min={0} max={1} value={r.rate} style={{width:"100%"}}/>
      <div>{r.converted} de {r.users} usuarios · IC 95 % de Wilson {pct(r.low)} – {pct(r.high)}</div>
      <div>{money(r.revenue)} netos · {money(r.arpu)} por usuario</div>
    </article>)}
    {data?.length===2 && <p>{data[0]!.high < data[1]!.low || data[1]!.high < data[0]!.low ?
      "Los intervalos no se superponen. Revisa la duración y el tamaño previstos antes de decidir." :
      "Los intervalos se superponen. La comparación es descriptiva."}</p>}
  </section>;
}
