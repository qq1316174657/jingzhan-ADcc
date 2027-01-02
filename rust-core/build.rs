fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("android") {
        // Android 15-17 16KB memory-page compatibility (ELF PT_LOAD 16KB alignment)
        println!("cargo:rustc-link-arg=-Wl,-z,max-page-size=16384");
    }
}
