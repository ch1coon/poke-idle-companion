plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Versão: o CI passa -PappVersion=1.2.3 (da tag v1.2.3). versionCode = 1*10000 + 2*100 + 3.
val appVersion = (findProperty("appVersion") as String?) ?: "0.1.0"
val appVersionCode = appVersion.split(".").map { it.toIntOrNull() ?: 0 }.let { (it.getOrElse(0) { 0 } * 10000) + (it.getOrElse(1) { 0 } * 100) + it.getOrElse(2) { 0 } }

// Chave de release (igual em todas as versões, senão o Android recusa a atualização).
// Vem de variáveis de ambiente no CI; sem elas o build usa a chave de debug.
val releaseKeystore = System.getenv("PIH_KEYSTORE")?.takeIf { it.isNotBlank() && file(it).exists() }

android {
    namespace = "io.github.pokeidlecompanion"
    compileSdk = 35

    defaultConfig {
        applicationId = "io.github.pokeidlecompanion"
        minSdk = 26
        targetSdk = 35
        versionCode = appVersionCode
        versionName = appVersion
    }

    buildFeatures { buildConfig = true }

    signingConfigs {
        if (releaseKeystore != null) create("release") {
            storeFile = file(releaseKeystore)
            storePassword = System.getenv("PIH_KEYSTORE_PASSWORD")
            keyAlias = System.getenv("PIH_KEY_ALIAS")
            keyPassword = System.getenv("PIH_KEY_PASSWORD")
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

// Gera assets/android-inject.js, plan.json e a cópia das extensões a partir de ../extensions.
val buildInject by tasks.registering(Exec::class) {
    workingDir = rootProject.projectDir.parentFile
    commandLine("node", "scripts/build-inject.mjs")
    inputs.dir(rootProject.projectDir.parentFile.resolve("extensions"))
    inputs.dir(rootProject.projectDir.parentFile.resolve("shared"))
    outputs.dir(projectDir.resolve("src/main/assets"))
}
tasks.named("preBuild") { dependsOn(buildInject) }

dependencies {
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.core:core-ktx:1.13.1")
}
