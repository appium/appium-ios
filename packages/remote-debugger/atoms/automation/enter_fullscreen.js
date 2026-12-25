function(){var AtomExport=(()=>{var t=Object.defineProperty;var R=Object.getOwnPropertyDescriptor;var L=Object.getOwnPropertyNames;var S=Object.prototype.hasOwnProperty;var s=(e,E)=>{for(var _ in E)t(e,_,{get:E[_],enumerable:!0})},i=(e,E,_,O)=>{if(E&&typeof E=="object"||typeof E=="function")for(let N of L(E))!S.call(e,N)&&N!==_&&t(e,N,{get:()=>E[N],enumerable:!(O=R(E,N))||O.enumerable});return e};var l=e=>i(t({},"__esModule",{value:!0}),e);var u={};s(u,{default:()=>n,isBotError:()=>A});function n(e){let E=document,_=document.documentElement;if(!E.webkitFullscreenEnabled){e(!1);return}if(E.webkitIsFullScreen){e(!0);return}let O=T=>{T.target!==_||!E.webkitIsFullScreen||I(!0)},N=T=>{T.target===_&&I(!!E.webkitIsFullScreen)};function I(T){document.removeEventListener("webkitfullscreenchange",O),_.removeEventListener("webkitfullscreenerror",N),e(T)}document.addEventListener("webkitfullscreenchange",O),_.addEventListener("webkitfullscreenerror",N),_.webkitRequestFullscreen()}var D=[];function A(e){return D.includes(e)}return l(u);})();

try {
  return AtomExport.default.apply(null,arguments);
} catch (e) {
  if (AtomExport.isBotError(e)) {
    throw new Error(JSON.stringify({state: e.state, message: e.message}));
  }
  throw e;
}
}
