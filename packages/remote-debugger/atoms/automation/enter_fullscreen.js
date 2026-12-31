function(){var AtomExport=(()=>{var T=Object.defineProperty;var R=Object.getOwnPropertyDescriptor;var e=Object.getOwnPropertyNames;var L=Object.prototype.hasOwnProperty;var S=(E,_)=>{for(var O in _)T(E,O,{get:_[O],enumerable:!0})},n=(E,_,O,t)=>{if(_&&typeof _=="object"||typeof _=="function")for(let N of e(_))!L.call(E,N)&&N!==O&&T(E,N,{get:()=>_[N],enumerable:!(t=R(_,N))||t.enumerable});return E};var D=E=>n(T({},"__esModule",{value:!0}),E);var U={};S(U,{default:()=>I,isBotError:()=>A});function I(E){if(!document.fullscreenEnabled){E(!1);return}if(document.fullscreenElement){E(!0);return}let _=()=>E(!!document.fullscreenElement);document.documentElement.requestFullscreen().then(_,_)}var s=[];function A(E){return s.includes(E)}return D(U);})();

try {
  return AtomExport.default.apply(null,arguments);
} catch (e) {
  if (AtomExport.isBotError(e)) {
    throw new Error(JSON.stringify({state: e.state, message: e.message}));
  }
  throw e;
}
}
