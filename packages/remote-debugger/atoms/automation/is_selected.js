function(){var AtomExport=(()=>{var l=Object.defineProperty;var N=Object.getOwnPropertyDescriptor;var m=Object.getOwnPropertyNames;var p=Object.prototype.hasOwnProperty;var T=(e,t)=>{for(var o in t)l(e,o,{get:t[o],enumerable:!0})},h=(e,t,o,r)=>{if(t&&typeof t=="object"||typeof t=="function")for(let n of m(t))!p.call(e,n)&&n!==o&&l(e,n,{get:()=>t[n],enumerable:!(r=N(t,n))||r.enumerable});return e};var b=e=>h(l({},"__esModule",{value:!0}),e);var L={};T(L,{default:()=>s,isBotError:()=>c});var O={15:"element not selectable",11:"element not visible",31:"unsupported operation",30:"unsupported operation",24:"invalid cookie domain",29:"invalid coordinates",12:"invalid element state",32:"invalid selector",51:"invalid selector",52:"invalid selector",17:"javascript error",405:"unknown method",34:"move target out of bounds",27:"no such alert",7:"no such element",8:"no such frame",23:"no such window",28:"script timeout",33:"session not created",10:"stale element reference",21:"timeout",25:"unable to set cookie",26:"unexpected alert open",13:"unknown error",9:"unknown command"};function g(e){return O[e]??"unknown error"}var u=[];function c(e){return u.includes(e)}var i=class extends Error{code;state;constructor(t,o=""){super(o),u.push(this),this.code=t,this.state=g(t);let r=this.state.replace(/(^|\s+)[a-z]/g,d=>d.toUpperCase().trimStart()).replace(/\s+/g,"");this.name=r.endsWith("Error")?r:`${r}Error`;let n=new Error(this.message);n.name=this.name,this.stack=n.stack||""}};function f(e,t){return e[t]}function a(e,t){return e instanceof HTMLFormElement?e.nodeType===Node.ELEMENT_NODE&&(!t||t==="FORM"):!!e&&e.nodeType===Node.ELEMENT_NODE&&(!t||e.tagName.toUpperCase()===t)}function E(e){if(a(e,"OPTION"))return!0;if(a(e,"INPUT")){let t=e.type.toLowerCase();return t==="checkbox"||t==="radio"}return!1}function s(e){if(!E(e))throw new i(15,"Element is not selectable");let t=e.type?.toLowerCase();return!!f(e,t==="checkbox"||t==="radio"?"checked":"selected")}return b(L);})();

try {
  return AtomExport.default.apply(null,arguments);
} catch (e) {
  if (AtomExport.isBotError(e)) {
    throw new Error(JSON.stringify({state: e.state, message: e.message}));
  }
  throw e;
}
}
