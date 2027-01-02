function(){var AtomExport=(()=>{var O=Object.defineProperty;var R=Object.getOwnPropertyDescriptor;var e=Object.getOwnPropertyNames;var L=Object.prototype.hasOwnProperty;var S=(E,_)=>{for(var T in _)O(E,T,{get:_[T],enumerable:!0})},n=(E,_,T,t)=>{if(_&&typeof _=="object"||typeof _=="function")for(let N of e(_))!L.call(E,N)&&N!==T&&O(E,N,{get:()=>_[N],enumerable:!(t=R(_,N))||t.enumerable});return E};var D=E=>n(O({},"__esModule",{value:!0}),E);var s={};S(s,{default:()=>I,isBotError:()=>A});function I(E){if(!document.fullscreenEnabled){E(!1);return}if(document.fullscreenElement){E(!0);return}let _=()=>E(!!document.fullscreenElement);document.documentElement.requestFullscreen().then(_,_)}var U=[];function A(E){return U.includes(E)}return D(s);})();

try {
  return AtomExport.default.apply(null,arguments);
} catch (e) {
  if (AtomExport.isBotError(e)) {
    throw new Error(JSON.stringify({state: e.state, message: e.message}));
  }
  throw e;
}
}
