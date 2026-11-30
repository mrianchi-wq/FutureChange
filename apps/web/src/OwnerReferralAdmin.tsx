import { useEffect,useState } from "react";
const API_BASE=import.meta.env.VITE_API_BASE_URL??"";
type Reward={id:string;plan_code:string;reward_amount_paise:number|string;status:string;created_at:string;paid_at:string|null;referrer_email:string;referrer_name:string|null;referred_email:string;referred_name:string|null;provider:string;provider_event_id:string;purchase_paid_at:string};
type Total={status:string;reward_count:number;amount_paise:number|string};
export default function OwnerReferralAdmin(){
 const [rewards,setRewards]=useState<Reward[]>([]);const [totals,setTotals]=useState<Total[]>([]);const [message,setMessage]=useState("");
 async function load(){const r=await fetch(API_BASE+"/owner/referrals/ledger",{credentials:"include"});const d=await r.json().catch(()=>null);if(!r.ok)throw new Error(d?.error??"Owner referral ledger unavailable.");setRewards(d.ledger?.rewards??[]);setTotals(d.ledger?.totals??[]);}
 useEffect(()=>{load().catch(e=>setMessage(e instanceof Error?e.message:"Owner referral ledger unavailable."));},[]);
 const money=(value:number|string)=>new Intl.NumberFormat("en-IN",{style:"currency",currency:"INR",maximumFractionDigits:0}).format(Number(value)/100);
 return <section className="security-tools"><h2>Master Owner · Referral Reward Audit</h2><p className="session-note">Read-only view of verified direct-referral rewards. No payout or manual ledger mutation is available here.</p>
 <div className="resume-grid">{totals.map(item=><article className="session-item" key={item.status}><strong>{item.status.toUpperCase()}</strong><h3>{money(item.amount_paise)}</h3><p>{item.reward_count} rewards</p></article>)}</div>
 <h3>Reward transactions</h3>{!rewards.length?<p className="muted">No verified referral rewards have been recorded.</p>:rewards.map(item=><article className="session-item" key={item.id}><strong>{money(item.reward_amount_paise)} · {item.plan_code.replace(/_/g," ")}</strong><p>Referrer: {item.referrer_name||item.referrer_email} ({item.referrer_email})</p><p>Referred customer: {item.referred_name||item.referred_email} ({item.referred_email})</p><p>Status: {item.status} · Provider: {item.provider}</p><small>Purchase verified: {new Date(item.purchase_paid_at).toLocaleString()} · Ledger entry: {new Date(item.created_at).toLocaleString()}</small></article>)}
 <p className="status-note" role="status">{message}</p></section>;
}
