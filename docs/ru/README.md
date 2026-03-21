# 📦 bun-monopub

[![npm version](https://img.shields.io/npm/v/bun-monopub.svg)](https://npmjs.org/package/bun-monopub)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

Невероятно быстрый и минималистичный инструмент для публикации
монорепозиториев (требует только [Bun](https://bun.sh/)). Идеально
работает как **самостоятельный GitHub Action** и как **локальная
CLI-утилита**.

[🇺🇸 Read in English](../../README.md)

## ✨ Возможности

- **Экшен Plug & Play:** Вам больше не нужно настраивать Node или Bun в
  ваших workflow — экшен сделает всё сам под капотом!
- **Поддержка монорепозиториев:** Автоматически находит поле `workspaces`
  в вашем корневом `package.json` и синхронно обновляет версии пакетов.
- **Безопасность (OIDC Provenance):** Полностью поддерживает крипто-подпись
  публикаций в NPM (`--provenance`) при запуске в GitHub Actions.
- **Интеграция с Node-RED:** Автоматически пингует реестр Node-RED для
  мгновенного обновления ваших палитр, если найдено поле `"node-red"`.
- **Интерактивный терминал:** При локальном запуске поддерживает
  подтверждение публикации через браузер (WebAuthn / 2FA).

## 🚀 Использование в GitHub Actions

Экшен делает автоматизацию релизов невероятно простой. Вы также можете
легко сохранить сгенерированные архивы как артефакты сборки.

```yaml
name: Release
on:
  push:
    tags:
      - 'v*'

permissions:
  id-token: write # Требуется для подписи provenance через OIDC
  contents: write # Требуется для создания GitHub Releases

jobs:
  publish:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6

      - name: Publish Packages
        uses: alex2844/action-bun-monopub@v1
        with:
          version: ${{ github.ref_name }}
        env:
          # Токен нужен ТОЛЬКО для публикации самой первой версии.
          # После настройки Trusted Publishing (OIDC) на сайте NPM,
          # удалите секрет из GitHub. Экшен автоматически перейдет
          # на бестокеновую аутентификацию!
          NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}

      - name: Upload Tarballs as Artifacts
        uses: actions/upload-artifact@v6
        with:
          name: npm-packages
          # Собирает все сгенерированные .tgz архивы из всех папок
          path: '**/*.tgz'
```

### Входные параметры (Inputs)

<!-- markdownlint-capture -->
<!-- markdownlint-disable MD013 -->
| Параметр | Тип | По умолчанию | Описание |
| --- | --- | --- | --- |
| `version` | string | `""` | Целевая версия (например, `1.2.3`). |
| `access` | string | `"public"` | Права доступа (`public` или `restricted`). |
| `keep-tarballs` | boolean | `true` | Не удалять `.tgz` архивы после публикации. |
| `registry-url` | string | `"https://registry.npmjs.org"` | URL реестра NPM. |
<!-- markdownlint-restore -->

## 💻 Использование как CLI (Локально)

Используйте инструмент локально для безопасного обновления версий и
публикации пакетов. NPM автоматически откроет ваш браузер для
подтверждения входа через WebAuthn или 2FA.

### Запуск на лету

```bash
bunx bun-monopub 1.2.3
```

### Глобальная установка

```bash
bun install -g bun-monopub
bun-monopub 1.2.3 --access public
```

### Флаги CLI

```text
Использование: bun-monopub [version] [options]

Аргументы:
  version              Целевая версия (например, 1.2.3).
                       Если пусто, берется из переменной INPUT_VERSION
                       или из корневого package.json.

Options:
  -a, --access         Права доступа: 'public' или 'restricted'
                       (по умолчанию: public)
  -k, --keep-tarballs  Не удалять собранные .tgz архивы после публикации
  -h, --help           Показать справку
  -v, --version        Показать версию утилиты
```