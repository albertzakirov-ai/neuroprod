(function(){
"use strict";
var nav=document.querySelector(".np-nav");if(!nav)return;
var adminLinks=document.querySelectorAll("[data-np-admin]"),epoch=0,bound=false;
function setAdmin(value){adminLinks.forEach(function(a){a.hidden=!value})}
function setAccount(value){nav.querySelectorAll(".np-account").forEach(function(a){a.textContent=value?"Личный кабинет":"Войти";if(a.hasAttribute("aria-current")&&!value)a.textContent="Вход"})}
window.NPConnectNav=function(client){if(!client||bound)return;bound=true;async function refresh(){var version=++epoch;setAdmin(false);try{var s=await client.auth.getSession();if(version!==epoch)return;if(!s.data.session){setAccount(false);return}var u=await client.auth.getUser();if(version!==epoch)return;if(u.error||!u.data.user){setAccount(false);return}setAccount(true);var role=await client.from("alumni_admins").select("user_id").eq("user_id",u.data.user.id).maybeSingle();if(version===epoch)setAdmin(!role.error&&!!role.data)}catch(e){if(version===epoch)setAdmin(false)}}
client.auth.onAuthStateChange(function(event){if(event==="SIGNED_OUT"){epoch++;setAdmin(false);setAccount(false)}else if(event==="SIGNED_IN"||event==="INITIAL_SESSION")setTimeout(refresh,0)});void refresh()};
if(nav.dataset.npPublic==="true"&&window.supabase){window.NPConnectNav(window.supabase.createClient("https://dbndcyncbzyfqajofagb.supabase.co","sb_publishable_HzRT3FZtU5Ob7zWjaq_RlQ_b5rdBZmI",{auth:{detectSessionInUrl:false,persistSession:true,autoRefreshToken:true}}))}
})();