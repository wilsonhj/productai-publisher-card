# Documentation

Start with the guide that matches what you are doing.

| Guide | Use it to |
|---|---|
| [Demo runbook](demo-runbook.md) | Present the card at the December 6 hackathon, or any later demo. |
| [Testing and validation](testing-and-validation.md) | Run the automated tests, validate a build by hand and sign off a release. |
| [Comparison validation](comparison-validation.md) | Independently test and adversarially review the automatic buying-options feature. |
| [Architecture](architecture.md) | Learn the modules, the request lifecycle, the access profiles and the security properties. |
| [API reference](api.md) | Look up a route, a request body, a response field or an error code. |
| [Configuration](configuration.md) | Look up an environment variable, its default and what the server refuses at startup. |
| [Deployment](deployment.md) | Run the card locally, in Docker, behind a TLS proxy, as a pilot or as a container preview. |
| [Product rules](product-rules.md) | Check what the card promises the shopper, the publisher and the provider. |
| [Purchase decisions](purchase-decisions.md) | Use the buying-options worksheet and the `compare-purchase-options` skill to compare sellers' checkout quotes. |
| [Provider access](provider-access.md) | Get and protect a SimplyCodes key and count calls against the daily allowance. |
| [Design record](design-record/README.md) | Read the dated plans, contracts and decisions that led here. |

## How the guides fit together

- The **product rules** say what must be true. The **architecture** says where each rule is enforced. The **validation guide** says how to check it.
- The **configuration** reference lists every setting. The **deployment** guide puts settings together into working profiles.
- The **demo runbook** is the short path through all of it for a presenter.

If a guide and the code disagree, the code is right and the guide has a defect. Fix the guide in the same change.
