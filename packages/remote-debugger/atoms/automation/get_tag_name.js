function(){var AtomExport=(()=>{var O=Object.defineProperty;var t=Object.getOwnPropertyDescriptor;var L=Object.getOwnPropertyNames;var S=Object.prototype.hasOwnProperty;var e=(E,_)=>{for(var T in _)O(E,T,{get:_[T],enumerable:!0})},n=(E,_,T,A)=>{if(_&&typeof _=="object"||typeof _=="function")for(let N of L(_))!S.call(E,N)&&N!==T&&O(E,N,{get:()=>_[N],enumerable:!(A=t(_,N))||A.enumerable});return E};var D=E=>n(O({},"__esModule",{value:!0}),E);var M={};e(M,{default:()=>I,isBotError:()=>R});function I(E){return E.tagName.toLowerCase()}var U=[];function R(E){return U.includes(E)}return D(M);})();

try {
  return AtomExport.default.apply(null,arguments);
} catch (e) {
  if (AtomExport.isBotError(e)) {
    throw new Error(JSON.stringify({state: e.state, message: e.message}));
  }
  throw e;
}
}
