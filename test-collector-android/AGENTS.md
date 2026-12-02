# test-collector-android

The Android collector, published to Maven Central as three modules in `collector/`:

- `test-data-uploader`: a Kotlin/JVM library with the models (`TestData`, `RunEnvironment`), the Retrofit and OkHttp upload client, and tracing (`TestObserver`). The other two modules depend on it.
- `unit-test-collector`: a Gradle plugin (`UnitTestCollectorPlugin`) that collects unit test results through Gradle's test listener API.
- `instrumented-test-collector`: an Android library with a JUnit `RunListener` (`InstrumentedTestCollector`) for on-device tests.

`example/` is a sample app for testing the instrumented collector on a device by hand.

## Build and test

Run these from this directory with JDK 17 and Android SDK 34. In an orb, `.agents/setup` installs both.

- Run CI's checks with `support/scripts/lint` (detekt), then `support/scripts/sdk-unit-tests`. Gradle's daemon sometimes crashes in containers; rerun once before investigating.
- Run one module or test, such as `./gradlew :collector:test-data-uploader:test --tests "com.buildkite.test.collector.android.models.RunEnvironmentTest"`.
- Format with `support/scripts/lint -F`.
- Instrumented tests need a device or emulator, which orbs don't have.

## Rules

- When bumping the version, update `VERSION_NAME` in `gradle.properties`, which keeps its `-SNAPSHOT` suffix, and `RunEnvironment.VERSION_NAME`, which doesn't. The release pipeline checks that they match the tag.
- The Android library module targets Java 8 and the JVM modules target Java 17, so keep `instrumented-test-collector` code Java 8 compatible.
