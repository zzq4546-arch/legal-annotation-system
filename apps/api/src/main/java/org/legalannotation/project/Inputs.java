package org.legalannotation.project;

import java.util.HashSet;
import java.util.Set;
import java.util.UUID;

import tools.jackson.databind.JsonNode;

final class Inputs {
    private Inputs() {}

    static void fields(JsonNode input, String... names) {
        if (!input.isObject() || !new HashSet<>(input.propertyNames()).equals(Set.of(names))) {
            throw ProjectError.malformed();
        }
    }

    static String text(JsonNode node, int max) {
        if (!node.isString()) throw ProjectError.malformed();
        return required(node.asString(), max);
    }

    static String required(String value, int max) {
        if (value == null || value.isBlank() || value.length() > max || value.indexOf(0) >= 0) throw ProjectError.malformed();
        return value.strip();
    }

    static UUID id(JsonNode value) {
        try {
            String input = text(value, 36);
            UUID id = UUID.fromString(input);
            if (!id.toString().equalsIgnoreCase(input)) throw ProjectError.malformed();
            return id;
        } catch (IllegalArgumentException ex) {
            throw ProjectError.malformed();
        }
    }
}
