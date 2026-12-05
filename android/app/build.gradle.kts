plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "io.github.pokeidlecompanion"
    compileSdk = 35

    defaultConfig {
        applicationId = "io.github.pokeidlecompanion"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            // APK para instalar direto no celular (sideload): assina com a chave de debug.
            signingConfig = signingConfigs.getByName("debug")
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
