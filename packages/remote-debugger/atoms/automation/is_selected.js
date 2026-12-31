function(){var AtomExport=(()=>{var l=Object.defineProperty;var T=Object.getOwnPropertyDescriptor;var O=Object.getOwnPropertyNames;var p=Object.prototype.hasOwnProperty;var _=(t,e)=>{for(var o in e)l(t,o,{get:e[o],enumerable:!0})},m=(t,e,o,r)=>{if(e&&typeof e=="object"||typeof e=="function")for(let n of O(e))!p.call(t,n)&&n!==o&&l(t,n,{get:()=>e[n],enumerable:!(r=T(e,n))||r.enumerable});return t};var d=t=>m(l({},"__esModule",{value:!0}),t);var S={};_(S,{default:()=>s,isBotError:()=>a});var L={15:"element not selectable",11:"element not visible",31:"unsupported operation",30:"unsupported operation",24:"invalid cookie domain",29:"invalid coordinates",12:"invalid element state",32:"invalid selector",51:"invalid selector",52:"invalid selector",17:"javascript error",405:"unknown method",34:"move target out of bounds",27:"no such alert",7:"no such element",8:"no such frame",23:"no such window",28:"script timeout",33:"session not created",10:"stale element reference",21:"timeout",25:"unable to set cookie",26:"unexpected alert open",13:"unknown error",9:"unknown command"};function h(t){return L[t]??"unknown error"}var u=[];function a(t){return u.includes(t)}var i=class extends Error{code;state;constructor(e,o=""){super(o),u.push(this),this.code=e,this.state=h(e);let r=this.state.replace(/(^|\s+)[a-z]/g,f=>f.toUpperCase().trimStart()).replace(/\s+/g,"");this.name=r.endsWith("Error")?r:`${r}Error`;let n=new Error(this.message);n.name=this.name,this.stack=n.stack||""}};function c(t,e){return t[e]}function E(t,e){return t instanceof HTMLFormElement?t.nodeType===Node.ELEMENT_NODE&&(!e||e==="FORM"):!!t&&t.nodeType===Node.ELEMENT_NODE&&(!e||t.tagName.toUpperCase()===e)}function N(t){if(E(t,"OPTION"))return!0;if(E(t,"INPUT")){let e=t.type.toLowerCase();return e==="checkbox"||e==="radio"}return!1}function s(t){if(!N(t))throw new i(15,"Element is not selectable");let e=t.type?.toLowerCase();return!!c(t,e==="checkbox"||e==="radio"?"checked":"selected")}return d(S);})();

try {
  return AtomExport.default.apply(null,arguments);
} catch (e) {
  if (AtomExport.isBotError(e)) {
    throw new Error(JSON.stringify({state: e.state, message: e.message}));
  }
  throw e;
}
}
