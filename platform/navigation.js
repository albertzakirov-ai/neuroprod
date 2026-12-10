(function(){
"use strict";
var nav=document.querySelector(".np-nav");if(!nav)return;
var adminLinks=document.querySelectorAll("[data-np-admin]"),epoch=0,bound=false;
function setAdmin(value){adminLinks.forEach(function(a){a.hidden=!value})}
window.NPConnectNav=function(client){if(!client||bound)return;bound=true;async function refresh(){var version=++epoch;setAdmin(false);try{var s=await client.auth.getSession();if(version!==epoch||!s.data.session)return;var u=await client.auth.getUser();if(version!==epoch||u.error||!u.data.user)return;var role=await client.from("alumni_admins").select("user_id").eq("user_id",u.data.user.id).maybeSingle();if(version===epoch)setAdmin(!role.error&&!!role.data)}catch(e){if(version===epoch)setAdmin(false)}}
client.auth.onAuthStateChange(function(event){if(event==="SIGNED_OUT"){epoch++;setAdmin(false)}else if(event==="SIGNED_IN"||event==="INITIAL_SESSION")setTimeout(refresh,0)});void refresh()};
if(nav.dataset.npPublic==="true"&&window.supabase){window.NPConnectNav(window.supabase.createClient("https://dbndcyncbzyfqajofagb.supabase.co","sb_publishable_HzRT3FZtU5Ob7zWjaq_RlQ_b5rdBZmI",{auth:{detectSessionInUrl:false,persistSession:true,autoRefreshToken:true}}))}
})();