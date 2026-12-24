// Command navbake bakes offline OSNAV01 navigation mesh archives for the web
// preview.
//
// Usage:
//
//	navbake mesh [-data ../web/data] [-out ../web/data/navigation_mesh.osnav] [-version YYYY.MM.DD]
package main

import (
	"fmt"
	"log"
	"os"
)

func usage() {
	fmt.Fprintln(os.Stderr, "usage: navbake mesh [flags]")
}

func main() {
	log.SetFlags(0)
	if len(os.Args) < 2 {
		usage()
		os.Exit(2)
	}
	var err error
	switch os.Args[1] {
	case "mesh":
		err = runMesh(os.Args[2:])
	default:
		usage()
		os.Exit(2)
	}
	if err != nil {
		log.Fatalf("navbake: %v", err)
	}
}
