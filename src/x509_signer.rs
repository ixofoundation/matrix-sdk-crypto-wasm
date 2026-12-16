// IXO build: the X.509 signer wrapper is removed together with the
// `experimental-x509-identity-verification` feature. Only the JS parameter
// types stay, so `OlmMachine.initialize`/`initFromStore` keep their signature.
use js_sys::{Promise, Uint8Array};
use wasm_bindgen::JsValue;
pub type X509SignFn = js_sys::Function<fn(Uint8Array) -> Promise<JsValue>>;
pub type X509ValidityFn = js_sys::Function<fn() -> JsValue>;
