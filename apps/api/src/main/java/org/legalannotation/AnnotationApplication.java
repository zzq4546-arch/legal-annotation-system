package org.legalannotation;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;

@SpringBootApplication
public class AnnotationApplication {
    public static void main(String[] args) {
        if (args.length == 1 && args[0].equals("migrate")) {
            Production.migrate();
            return;
        }
        var app = new SpringApplication(AnnotationApplication.class);
        app.addInitializers(context -> Production.check(context.getEnvironment()));
        app.run(args);
    }
}
