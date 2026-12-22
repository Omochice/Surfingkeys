# @sk/common

Small building blocks shared by the other packages.
It owns the error vocabulary they share, `SkError`, whose variants name Surfingkeys and WebExtension failures, but it calls no browser API and imports no other `@sk/*` package, so any layer may depend on it without inheriting heavier concerns.

## Responsibilities

It provides result-handling utilities for modelling fallible operations without throwing, together with small general-purpose helpers.

## Boundaries

This is the lowest application layer above `@sk/types`.
It must stay free of browser APIs and feature logic.
